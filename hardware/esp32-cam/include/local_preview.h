#pragma once

#include <Arduino.h>
#include <ArduinoJson.h>
#include <esp_http_server.h>

#include "camera_manager.h"

namespace fitsync {

// Optional LAN-only local camera preview server.
// SECURITY: Never port-forward or expose this server to the public internet.
// Production remote access uses authenticated FastAPI server-proxied frames.
class LocalPreviewServer {
 public:
  bool begin(CameraManager* cam, uint16_t port, const String& token) {
    cam_ = cam;
    token_ = token;

    httpd_config_t config = HTTPD_DEFAULT_CONFIG();
    config.server_port = port;
    config.ctrl_port = port + 32700;
    config.stack_size = 6144;
    config.lru_purge_enable = true;

    if (httpd_start(&server_, &config) != ESP_OK) {
      server_ = nullptr;
      return false;
    }

    httpd_uri_t statusUri = {"/status", HTTP_GET, handleStatus, this};
    httpd_uri_t captureUri = {"/capture", HTTP_GET, handleCapture, this};
    httpd_uri_t previewUri = {"/preview", HTTP_GET, handlePreview, this};

    httpd_register_uri_handler(server_, &statusUri);
    httpd_register_uri_handler(server_, &captureUri);
    httpd_register_uri_handler(server_, &previewUri);
    return true;
  }

  void stop() {
    if (server_) {
      httpd_stop(server_);
      server_ = nullptr;
    }
  }

 private:
  bool isAuthorized(httpd_req_t* req) const {
    if (token_.isEmpty()) return true;

    // 1. Check X-Preview-Token header
    size_t hdrLen = httpd_req_get_hdr_value_len(req, "X-Preview-Token");
    if (hdrLen > 0 && hdrLen < 128) {
      char buf[128];
      if (httpd_req_get_hdr_value_str(req, "X-Preview-Token", buf, sizeof(buf)) == ESP_OK) {
        if (token_ == String(buf)) return true;
      }
    }

    // 2. Check ?token=... query parameter for browser <img> preview on LAN
    size_t qLen = httpd_req_get_url_query_len(req);
    if (qLen > 0 && qLen < 256) {
      char qbuf[256];
      char val[128];
      if (httpd_req_get_url_query_str(req, qbuf, sizeof(qbuf)) == ESP_OK &&
          httpd_query_key_value(qbuf, "token", val, sizeof(val)) == ESP_OK) {
        if (token_ == String(val)) return true;
      }
    }
    return false;
  }

  static esp_err_t sendUnauthorized(httpd_req_t* req) {
    httpd_resp_set_status(req, "401 Unauthorized");
    httpd_resp_set_type(req, "application/json");
    return httpd_resp_sendstr(req, "{\"error\":\"Missing or invalid local preview token\"}");
  }

  static esp_err_t handleStatus(httpd_req_t* req) {
    auto* self = static_cast<LocalPreviewServer*>(req->user_ctx);
    if (!self->isAuthorized(req)) return sendUnauthorized(req);

    const CameraStatus& st = self->cam_->status();
    JsonDocument doc;
    doc["board"] = FITSYNC_BOARD_NAME;
    doc["firmware"] = FITSYNC_FW_VERSION;
    doc["camera_initialized"] = st.initialized;
    doc["has_psram"] = st.hasPsram;
    doc["resolution"] = st.resolution;
    doc["jpeg_quality"] = st.jpegQuality;
    doc["free_heap"] = ESP.getFreeHeap();
    doc["uptime_ms"] = millis();

    String out;
    serializeJson(doc, out);
    httpd_resp_set_type(req, "application/json");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_sendstr(req, out.c_str());
  }

  static esp_err_t handleCapture(httpd_req_t* req) {
    auto* self = static_cast<LocalPreviewServer*>(req->user_ctx);
    if (!self->isAuthorized(req)) return sendUnauthorized(req);

    CapturedFrame frame;
    if (!self->cam_->captureJpeg(frame)) {
      httpd_resp_set_status(req, "503 Service Unavailable");
      return httpd_resp_sendstr(req, "Camera capture failed");
    }

    httpd_resp_set_type(req, "image/jpeg");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    httpd_resp_set_hdr(req, "X-Frame-SHA256", frame.sha256Hex.c_str());
    return httpd_resp_send(req, reinterpret_cast<const char*>(frame.jpeg.data()), frame.jpeg.size());
  }

  static esp_err_t handlePreview(httpd_req_t* req) {
    auto* self = static_cast<LocalPreviewServer*>(req->user_ctx);
    if (!self->isAuthorized(req)) return sendUnauthorized(req);

    static const char* kContentType = "multipart/x-mixed-replace;boundary=fitsyncframe";
    static const char* kBoundary = "\r\n--fitsyncframe\r\n";
    static const char* kPartHeader = "Content-Type: image/jpeg\r\nContent-Length: %u\r\n\r\n";

    httpd_resp_set_type(req, kContentType);
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");

    // Cap MJPEG frames per connection so background command polling never starves
    for (int i = 0; i < 120; ++i) {
      CapturedFrame frame;
      if (!self->cam_->captureJpeg(frame)) {
        delay(200);
        continue;
      }
      char hdr[96];
      int hdrLen = snprintf(hdr, sizeof(hdr), kPartHeader, static_cast<unsigned>(frame.jpeg.size()));
      if (httpd_resp_send_chunk(req, kBoundary, strlen(kBoundary)) != ESP_OK ||
          httpd_resp_send_chunk(req, hdr, hdrLen) != ESP_OK ||
          httpd_resp_send_chunk(req, reinterpret_cast<const char*>(frame.jpeg.data()), frame.jpeg.size()) != ESP_OK) {
        break;
      }
      delay(150);  // ~6 fps preview to keep ESP32 thermal and Wi-Fi overhead low
    }
    return ESP_OK;
  }

  CameraManager* cam_ = nullptr;
  httpd_handle_t server_ = nullptr;
  String token_;
};

}  // namespace fitsync
