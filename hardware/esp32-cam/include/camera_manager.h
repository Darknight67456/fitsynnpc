#pragma once

#include <Arduino.h>
#include <esp_camera.h>
#include <mbedtls/sha256.h>
#include <string>
#include <vector>

#include "board_config.h"
#include "device_logic.h"

namespace fitsync {

struct CameraStatus {
  bool initialized = false;
  bool hasPsram = false;
  uint16_t sensorPid = 0;
  String resolution = "SVGA";
  int jpegQuality = 12;
  uint32_t consecutiveFailures = 0;
  String lastError = "";
};

struct CapturedFrame {
  std::vector<uint8_t> jpeg;
  std::string sha256Hex;
  uint16_t width = 0;
  uint16_t height = 0;
  uint32_t capturedAtMs = 0;
};

class CameraManager {
 public:
  static framesize_t parseFrameSize(const String& label, bool hasPsram) {
    String up = label;
    up.toUpperCase();
    if (!hasPsram) {
      // Without PSRAM, restrict to VGA or smaller to prevent OOM panics
      if (up == "QVGA") return FRAMESIZE_QVGA;
      if (up == "CIF") return FRAMESIZE_CIF;
      return FRAMESIZE_VGA;
    }
    if (up == "QVGA") return FRAMESIZE_QVGA;
    if (up == "VGA") return FRAMESIZE_VGA;
    if (up == "SVGA") return FRAMESIZE_SVGA;
    if (up == "XGA") return FRAMESIZE_XGA;
    if (up == "SXGA") return FRAMESIZE_SXGA;
    if (up == "UXGA") return FRAMESIZE_UXGA;
    return FRAMESIZE_SVGA;
  }

  static String frameSizeLabel(framesize_t fs) {
    switch (fs) {
      case FRAMESIZE_QVGA: return "QVGA";
      case FRAMESIZE_CIF:  return "CIF";
      case FRAMESIZE_VGA:  return "VGA";
      case FRAMESIZE_SVGA: return "SVGA";
      case FRAMESIZE_XGA:  return "XGA";
      case FRAMESIZE_SXGA: return "SXGA";
      case FRAMESIZE_UXGA: return "UXGA";
      default:             return "SVGA";
    }
  }

  bool begin(const String& resolutionLabel, int jpegQuality) {
    status_.hasPsram = psramFound();
    int clampedQuality = constrain(jpegQuality, 10, 63);
    framesize_t targetSize = parseFrameSize(resolutionLabel, status_.hasPsram);

    camera_config_t config = {};
    config.ledc_channel = LEDC_CHANNEL_0;
    config.ledc_timer = LEDC_TIMER_0;
    config.pin_d0 = Y2_GPIO_NUM;
    config.pin_d1 = Y3_GPIO_NUM;
    config.pin_d2 = Y4_GPIO_NUM;
    config.pin_d3 = Y5_GPIO_NUM;
    config.pin_d4 = Y6_GPIO_NUM;
    config.pin_d5 = Y7_GPIO_NUM;
    config.pin_d6 = Y8_GPIO_NUM;
    config.pin_d7 = Y9_GPIO_NUM;
    config.pin_xclk = XCLK_GPIO_NUM;
    config.pin_pclk = PCLK_GPIO_NUM;
    config.pin_vsync = VSYNC_GPIO_NUM;
    config.pin_href = HREF_GPIO_NUM;
    config.pin_sccb_sda = SIOD_GPIO_NUM;
    config.pin_sccb_scl = SIOC_GPIO_NUM;
    config.pin_pwdn = PWDN_GPIO_NUM;
    config.pin_reset = RESET_GPIO_NUM;
    config.xclk_freq_hz = 20000000;
    config.pixel_format = PIXFORMAT_JPEG;
    config.frame_size = targetSize;
    config.jpeg_quality = clampedQuality;
    config.fb_count = status_.hasPsram ? 2 : 1;
    config.fb_location = status_.hasPsram ? CAMERA_FB_IN_PSRAM : CAMERA_FB_IN_DRAM;
    config.grab_mode = status_.hasPsram ? CAMERA_GRAB_LATEST : CAMERA_GRAB_WHEN_EMPTY;

    esp_err_t err = esp_camera_init(&config);
    if (err != ESP_OK) {
      status_.initialized = false;
      status_.lastError = String("esp_camera_init failed: 0x") + String(err, HEX);
      return false;
    }

    sensor_t* s = esp_camera_sensor_get();
    if (s) {
      status_.sensorPid = s->id.PID;
      // Stable indoor studio auto-exposure & white balance defaults
      s->set_whitebal(s, 1);
      s->set_awb_gain(s, 1);
      s->set_exposure_ctrl(s, 1);
      s->set_aec2(s, 1);
      s->set_gain_ctrl(s, 1);
      s->set_lenc(s, 1);
    }

    status_.initialized = true;
    status_.resolution = frameSizeLabel(targetSize);
    status_.jpegQuality = clampedQuality;
    status_.consecutiveFailures = 0;
    status_.lastError = "";
    return true;
  }

  bool reconfigure(const String& resolutionLabel, int jpegQuality) {
    if (!status_.initialized) {
      return begin(resolutionLabel, jpegQuality);
    }
    sensor_t* s = esp_camera_sensor_get();
    if (!s) return false;
    framesize_t targetSize = parseFrameSize(resolutionLabel, status_.hasPsram);
    int clampedQuality = constrain(jpegQuality, 10, 63);
    if (s->set_framesize(s, targetSize) != 0) return false;
    if (s->set_quality(s, clampedQuality) != 0) return false;
    status_.resolution = frameSizeLabel(targetSize);
    status_.jpegQuality = clampedQuality;
    return true;
  }

  bool recover() {
    esp_camera_deinit();
    delay(250);
    return begin(status_.resolution, status_.jpegQuality);
  }

  bool captureJpeg(CapturedFrame& out) {
    if (!status_.initialized) {
      status_.lastError = "Camera not initialized";
      status_.consecutiveFailures++;
      return false;
    }

    // Flush one stale DMA frame when double-buffered so the capture reflects right now
    if (status_.hasPsram) {
      camera_fb_t* stale = esp_camera_fb_get();
      if (stale) {
        esp_camera_fb_return(stale);
      }
    }

    camera_fb_t* fb = esp_camera_fb_get();
    if (!fb) {
      status_.lastError = "esp_camera_fb_get returned NULL";
      status_.consecutiveFailures++;
      return false;
    }

    bool valid = (fb->format == PIXFORMAT_JPEG) &&
                 isValidJpegBuffer(fb->buf, fb->len);
    if (!valid) {
      status_.lastError = "Captured JPEG failed signature/size validation";
      status_.consecutiveFailures++;
      esp_camera_fb_return(fb);
      return false;
    }

    out.jpeg.assign(fb->buf, fb->buf + fb->len);
    out.width = fb->width;
    out.height = fb->height;
    out.capturedAtMs = millis();
    out.sha256Hex = computeSha256Hex(fb->buf, fb->len);

    esp_camera_fb_return(fb);
    status_.consecutiveFailures = 0;
    status_.lastError = "";
    return true;
  }

  static std::string computeSha256Hex(const uint8_t* data, size_t len) {
    uint8_t digest[32];
    mbedtls_sha256_context ctx;
    mbedtls_sha256_init(&ctx);
    mbedtls_sha256_starts(&ctx, 0);
    mbedtls_sha256_update(&ctx, data, len);
    mbedtls_sha256_finish(&ctx, digest);
    mbedtls_sha256_free(&ctx);

    static const char* kHex = "0123456789abcdef";
    std::string hex;
    hex.reserve(64);
    for (uint8_t b : digest) {
      hex.push_back(kHex[(b >> 4) & 0x0F]);
      hex.push_back(kHex[b & 0x0F]);
    }
    return hex;
  }

  const CameraStatus& status() const { return status_; }

 private:
  CameraStatus status_;
};

}  // namespace fitsync
