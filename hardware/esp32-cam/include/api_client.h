#pragma once

#include <Arduino.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <string>
#include <vector>

#include "board_config.h"
#include "camera_manager.h"
#include "device_logic.h"

namespace fitsync {

struct DeviceConfig {
  String wifiSsid;
  String wifiPassword;
  String apiBaseUrl;
  String deviceName;
  String deviceIdentifier;
  String deviceId;
  String deviceToken;
  String cameraResolution;
  int jpegQuality = 12;
  String localPreviewToken;
  bool tlsInsecureDev = false;
};

struct RemoteCommand {
  String commandId;
  String commandType;  // e.g. "capture_frame"
  String sessionId;
  String resolution;
  int jpegQuality = 0;
};

struct FrameUploadResult {
  bool ok = false;
  int httpStatus = 0;
  String sessionId;
  String jobStatus;
  String errorMessage;
};

class FitSyncApiClient {
 public:
  void configure(const DeviceConfig* cfg, uint32_t connectTimeoutMs, uint32_t requestTimeoutMs) {
    cfg_ = cfg;
    connectTimeoutMs_ = connectTimeoutMs;
    requestTimeoutMs_ = requestTimeoutMs;
  }

  bool isRegistered() const {
    return cfg_ && cfg_->deviceId.length() > 0 && cfg_->deviceToken.length() > 0;
  }

  // Exchange short-lived pairing code for a scoped device_id + device_token
  bool registerDevice(const String& pairingCode,
                      const CameraStatus& camStatus,
                      String& outDeviceId,
                      String& outDeviceToken,
                      String& outError) {
    if (!cfg_ || pairingCode.isEmpty()) {
      outError = "Pairing code is empty";
      return false;
    }

    JsonDocument doc;
    doc["pairing_code"] = pairingCode;
    doc["device_identifier"] = cfg_->deviceIdentifier;
    doc["device_name"] = cfg_->deviceName;
    doc["firmware_version"] = FITSYNC_FW_VERSION;
    doc["board_model"] = FITSYNC_BOARD_NAME;
    doc["has_psram"] = camStatus.hasPsram;
    doc["camera_ready"] = camStatus.initialized;

    String payload;
    serializeJson(doc, payload);

    String body;
    int code = postJson("/api/v1/iot/devices/register", payload, false, body);
    if (code < 200 || code >= 300) {
      outError = "Register HTTP " + String(code) + ": " + body.substring(0, 160);
      return false;
    }

    JsonDocument resp;
    if (deserializeJson(resp, body) != DeserializationError::Ok) {
      outError = "Invalid JSON in register response";
      return false;
    }

    outDeviceId = resp["device_id"] | "";
    outDeviceToken = resp["device_token"] | "";
    if (outDeviceId.isEmpty() || outDeviceToken.isEmpty()) {
      outError = "Missing device_id or device_token in register response";
      return false;
    }
    return true;
  }

  // Report device health, camera status, memory, RSSI, and firmware version
  bool sendHeartbeat(const CameraStatus& camStatus,
                     DeviceLedState ledState,
                     String& outServerJobStatus) {
    if (!isRegistered()) return false;

    JsonDocument doc;
    doc["firmware_version"] = FITSYNC_FW_VERSION;
    doc["status"] = camStatus.initialized ? "online" : "degraded";
    doc["led_state"] = ledStateName(ledState);
    doc["uptime_ms"] = millis();
    doc["wifi_rssi"] = WiFi.RSSI();
    doc["local_ip"] = WiFi.localIP().toString();
    doc["free_heap_bytes"] = ESP.getFreeHeap();
    doc["free_psram_bytes"] = ESP.getFreePsram();
    doc["camera"]["initialized"] = camStatus.initialized;
    doc["camera"]["sensor_pid"] = camStatus.sensorPid;
    doc["camera"]["resolution"] = camStatus.resolution;
    doc["camera"]["jpeg_quality"] = camStatus.jpegQuality;
    doc["camera"]["consecutive_failures"] = camStatus.consecutiveFailures;
    if (!camStatus.lastError.isEmpty()) {
      doc["camera"]["last_error"] = camStatus.lastError;
    }

    String payload;
    serializeJson(doc, payload);

    String body;
    String path = "/api/v1/iot/devices/" + cfg_->deviceId + "/heartbeat";
    int code = postJson(path, payload, true, body);
    if (code < 200 || code >= 300) {
      return false;
    }

    JsonDocument resp;
    if (deserializeJson(resp, body) == DeserializationError::Ok) {
      outServerJobStatus = resp["active_job_status"] | "";
    }
    return true;
  }

  // Device-initiated polling for pending remote capture commands (NAT-safe)
  bool pollCommands(std::vector<RemoteCommand>& outCommands) {
    outCommands.clear();
    if (!isRegistered()) return false;

    String body;
    String path = "/api/v1/iot/devices/" + cfg_->deviceId + "/commands";
    int code = getJson(path, true, body);
    if (code < 200 || code >= 300) {
      return false;
    }

    JsonDocument resp;
    if (deserializeJson(resp, body) != DeserializationError::Ok) {
      return false;
    }

    JsonArray arr = resp["commands"].as<JsonArray>();
    for (JsonObject item : arr) {
      RemoteCommand cmd;
      cmd.commandId = item["id"] | item["command_id"] | "";
      cmd.commandType = item["command_type"] | "";
      cmd.sessionId = item["session_id"] | "";
      cmd.resolution = item["resolution"] | "";
      cmd.jpegQuality = item["jpeg_quality"] | 0;
      if (!cmd.commandId.isEmpty() && !cmd.commandType.isEmpty()) {
        outCommands.push_back(cmd);
      }
    }
    return true;
  }

  // Multipart JPEG frame upload with retry + exponential backoff
  FrameUploadResult uploadFrameWithRetry(const CapturedFrame& frame,
                                         const String& commandId,
                                         uint8_t maxRetries,
                                         uint32_t backoffBaseMs,
                                         uint32_t backoffMaxMs) {
    FrameUploadResult lastResult;
    for (uint8_t attempt = 0; attempt <= maxRetries; ++attempt) {
      lastResult = uploadFrameOnce(frame, commandId);
      if (lastResult.ok) {
        return lastResult;
      }
      // Do not retry 4xx client errors (except 408 / 429)
      if (lastResult.httpStatus >= 400 && lastResult.httpStatus < 500 &&
          lastResult.httpStatus != 408 && lastResult.httpStatus != 429) {
        return lastResult;
      }
      if (attempt < maxRetries) {
        uint32_t waitMs = computeBackoffMs(attempt, backoffBaseMs, backoffMaxMs, esp_random() % 1000);
        delay(waitMs);
      }
    }
    return lastResult;
  }

 private:
  bool beginHttp(HTTPClient& http, WiFiClient& plainClient, WiFiClientSecure& tlsClient,
                 const String& path, bool includeAuth) {
    String url = cfg_->apiBaseUrl;
    while (url.endsWith("/")) url.remove(url.length() - 1);
    url += path;

    bool ok = false;
    if (url.startsWith("https://")) {
      if (cfg_->tlsInsecureDev) {
        tlsClient.setInsecure();
      }
      ok = http.begin(tlsClient, url);
    } else {
      ok = http.begin(plainClient, url);
    }
    if (!ok) return false;

    http.setConnectTimeout(connectTimeoutMs_);
    http.setTimeout(requestTimeoutMs_);
    if (includeAuth && !cfg_->deviceToken.isEmpty()) {
      http.addHeader("X-Device-Token", cfg_->deviceToken);
    }
    return true;
  }

  int getJson(const String& path, bool includeAuth, String& outBody) {
    HTTPClient http;
    WiFiClient plainClient;
    WiFiClientSecure tlsClient;
    if (!beginHttp(http, plainClient, tlsClient, path, includeAuth)) return -1;
    int code = http.GET();
    if (code > 0) outBody = http.getString();
    http.end();
    return code;
  }

  int postJson(const String& path, const String& payload, bool includeAuth, String& outBody) {
    HTTPClient http;
    WiFiClient plainClient;
    WiFiClientSecure tlsClient;
    if (!beginHttp(http, plainClient, tlsClient, path, includeAuth)) return -1;
    http.addHeader("Content-Type", "application/json");
    int code = http.POST(payload);
    if (code > 0) outBody = http.getString();
    http.end();
    return code;
  }

  FrameUploadResult uploadFrameOnce(const CapturedFrame& frame, const String& commandId) {
    FrameUploadResult res;
    if (!isRegistered()) {
      res.errorMessage = "Device not registered";
      return res;
    }

    const String boundary = "----FitSyncCamBoundary7MA4YWxkTrZu0gW";
    String head;
    head.reserve(512);

    if (!commandId.isEmpty()) {
      head += "--" + boundary + "\r\n";
      head += "Content-Disposition: form-data; name=\"command_id\"\r\n\r\n";
      head += commandId + "\r\n";
    }
    head += "--" + boundary + "\r\n";
    head += "Content-Disposition: form-data; name=\"sha256\"\r\n\r\n";
    head += String(frame.sha256Hex.c_str()) + "\r\n";
    head += "--" + boundary + "\r\n";
    head += "Content-Disposition: form-data; name=\"width\"\r\n\r\n";
    head += String(frame.width) + "\r\n";
    head += "--" + boundary + "\r\n";
    head += "Content-Disposition: form-data; name=\"height\"\r\n\r\n";
    head += String(frame.height) + "\r\n";
    head += "--" + boundary + "\r\n";
    head += "Content-Disposition: form-data; name=\"file\"; filename=\"frame.jpg\"\r\n";
    head += "Content-Type: image/jpeg\r\n\r\n";

    String tail = "\r\n--" + boundary + "--\r\n";

    std::vector<uint8_t> body;
    body.reserve(head.length() + frame.jpeg.size() + tail.length());
    body.insert(body.end(), head.begin(), head.end());
    body.insert(body.end(), frame.jpeg.begin(), frame.jpeg.end());
    body.insert(body.end(), tail.begin(), tail.end());

    HTTPClient http;
    WiFiClient plainClient;
    WiFiClientSecure tlsClient;
    String path = "/api/v1/iot/devices/" + cfg_->deviceId + "/frames";
    if (!beginHttp(http, plainClient, tlsClient, path, true)) {
      res.errorMessage = "HTTP begin failed";
      return res;
    }

    http.addHeader("Content-Type", "multipart/form-data; boundary=" + boundary);
    http.addHeader("X-Frame-SHA256", String(frame.sha256Hex.c_str()));
    if (!commandId.isEmpty()) {
      http.addHeader("X-Command-Id", commandId);
      http.addHeader("X-Idempotency-Key", commandId);
    }

    res.httpStatus = http.POST(body.data(), body.size());
    String respText = res.httpStatus > 0 ? http.getString() : "";
    http.end();

    if (res.httpStatus >= 200 && res.httpStatus < 300) {
      res.ok = true;
      JsonDocument resp;
      if (deserializeJson(resp, respText) == DeserializationError::Ok) {
        res.sessionId = resp["session_id"] | "";
        res.jobStatus = resp["status"] | "uploaded";
      }
      return res;
    }

    res.errorMessage = "Upload HTTP " + String(res.httpStatus) + ": " + respText.substring(0, 160);
    return res;
  }

  const DeviceConfig* cfg_ = nullptr;
  uint32_t connectTimeoutMs_ = 8000;
  uint32_t requestTimeoutMs_ = 20000;
};

}  // namespace fitsync
