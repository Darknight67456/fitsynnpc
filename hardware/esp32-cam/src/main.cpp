// FitSync Module 4 — ESP32-CAM Smart Fashion & IoT Fitting Room Firmware
// Hardware Role: Capture & upload validated JPEG frames + status telemetry ONLY.
// No ML inference (Fashion-CLIP, Gemini, CatVTON) runs on the microcontroller.

#include <Arduino.h>
#include <Preferences.h>
#include <WiFi.h>
#include <vector>

#if __has_include("fitsync_config.h")
#include "fitsync_config.h"
#else
#include "fitsync_config.example.h"
#endif

#include "api_client.h"
#include "board_config.h"
#include "camera_manager.h"
#include "device_logic.h"
#include "local_preview.h"
#include "status_led.h"

using namespace fitsync;

namespace {

Preferences gPrefs;
DeviceConfig gCfg;
CameraManager gCam;
StatusLedController gLed;
FitSyncApiClient gApi;
LocalPreviewServer gPreview;
CommandDeduplicator gCmdDedup(32);
DuplicateFrameGuard gDupGuard(DUPLICATE_FRAME_WINDOW_MS);

uint32_t gLastWifiAttemptMs = 0;
uint8_t gWifiRetryAttempt = 0;
uint32_t gLastHeartbeatMs = 0;
uint32_t gLastPollMs = 0;
uint32_t gAiProcessingUntilMs = 0;
bool gPreviewStarted = false;
String gPendingPairingCode = DEFAULT_PAIRING_CODE;

String buildUniqueDeviceIdentifier() {
  uint64_t mac = ESP.getEfuseMac();
  char buf[32];
  snprintf(buf, sizeof(buf), "fitsync-cam-%04X%08X",
           static_cast<uint16_t>(mac >> 32),
           static_cast<uint32_t>(mac & 0xFFFFFFFF));
  return String(buf);
}

void loadConfigFromNvs() {
  gPrefs.begin("fitsync", false);
  gCfg.wifiSsid = gPrefs.getString("wifi_ssid", DEFAULT_WIFI_SSID);
  gCfg.wifiPassword = gPrefs.getString("wifi_pass", DEFAULT_WIFI_PASSWORD);
  gCfg.apiBaseUrl = gPrefs.getString("api_url", DEFAULT_API_BASE_URL);
  gCfg.deviceName = gPrefs.getString("dev_name", DEFAULT_DEVICE_NAME);
  gCfg.deviceId = gPrefs.getString("dev_id", "");
  gCfg.deviceToken = gPrefs.getString("dev_token", "");
  gCfg.cameraResolution = gPrefs.getString("cam_res", DEFAULT_CAMERA_RESOLUTION);
  gCfg.jpegQuality = gPrefs.getInt("cam_qual", DEFAULT_JPEG_QUALITY);
  gCfg.localPreviewToken = gPrefs.getString("prv_token", DEFAULT_LOCAL_PREVIEW_TOKEN);
  gCfg.tlsInsecureDev = (FITSYNC_TLS_INSECURE_DEV != 0);
  gCfg.deviceIdentifier = buildUniqueDeviceIdentifier();
}

void saveDeviceCredentials(const String& deviceId, const String& deviceToken) {
  gCfg.deviceId = deviceId;
  gCfg.deviceToken = deviceToken;
  gPrefs.putString("dev_id", deviceId);
  gPrefs.putString("dev_token", deviceToken);
}

void connectWifiIfNeeded(uint32_t nowMs) {
  if (WiFi.status() == WL_CONNECTED) {
    gWifiRetryAttempt = 0;
    return;
  }
  gLed.setState(DeviceLedState::ERROR);

  if (gCfg.wifiSsid.isEmpty() || gCfg.wifiSsid == "YOUR_WIFI_SSID") {
    return;
  }

  uint32_t waitMs = computeBackoffMs(gWifiRetryAttempt, BACKOFF_BASE_MS, BACKOFF_MAX_MS, esp_random() % 1000);
  if (gLastWifiAttemptMs != 0 && (nowMs - gLastWifiAttemptMs) < waitMs) {
    return;
  }

  gLastWifiAttemptMs = nowMs;
  if (gWifiRetryAttempt < 8) gWifiRetryAttempt++;

  Serial.printf("[WiFi] Connecting to SSID '%s' (attempt %u)...\n",
                gCfg.wifiSsid.c_str(), static_cast<unsigned>(gWifiRetryAttempt));
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(gCfg.wifiSsid.c_str(), gCfg.wifiPassword.c_str());

  uint32_t start = millis();
  while (WiFi.status() != WL_CONNECTED && (millis() - start) < 10000UL) {
    gLed.tick(millis());
    delay(100);
  }

  if (WiFi.status() == WL_CONNECTED) {
    gWifiRetryAttempt = 0;
    Serial.printf("[WiFi] Connected. IP=%s RSSI=%d dBm\n",
                  WiFi.localIP().toString().c_str(), WiFi.RSSI());
    if (gCam.status().initialized) {
      gLed.setState(DeviceLedState::READY);
    }
#if FITSYNC_ENABLE_LOCAL_PREVIEW
    if (!gPreviewStarted && gCam.status().initialized) {
      gPreviewStarted = gPreview.begin(&gCam, LOCAL_PREVIEW_PORT, gCfg.localPreviewToken);
      Serial.printf("[Preview] Local LAN server %s on port %u\n",
                    gPreviewStarted ? "started" : "FAILED", LOCAL_PREVIEW_PORT);
    }
#endif
  } else {
    Serial.println("[WiFi] Connection attempt timed out; will retry with backoff.");
  }
}

void attemptRegistration(const String& pairingCode) {
  if (WiFi.status() != WL_CONNECTED || pairingCode.isEmpty()) return;

  gLed.setState(DeviceLedState::CAPTURING);
  String devId, devToken, err;
  if (gApi.registerDevice(pairingCode, gCam.status(), devId, devToken, err)) {
    saveDeviceCredentials(devId, devToken);
    gPendingPairingCode = "";
    Serial.printf("[IoT] Registered successfully. device_id=%s (token stored in NVS)\n",
                  devId.c_str());
    gLed.setState(DeviceLedState::READY);
  } else {
    Serial.printf("[IoT] Registration failed: %s\n", err.c_str());
    gLed.setState(DeviceLedState::ERROR);
  }
}

void executeCaptureAndUpload(const String& commandId, bool forceUpload) {
  if (!gCam.status().initialized) {
    Serial.println("[Camera] Not initialized; attempting recovery...");
    if (!gCam.recover()) {
      gLed.setState(DeviceLedState::ERROR);
      return;
    }
  }

  gLed.setState(DeviceLedState::CAPTURING);
  CapturedFrame frame;
  if (!gCam.captureJpeg(frame)) {
    Serial.printf("[Camera] Capture failed: %s (consecutive=%u)\n",
                  gCam.status().lastError.c_str(),
                  static_cast<unsigned>(gCam.status().consecutiveFailures));
    if (gCam.status().consecutiveFailures >= MAX_CONSECUTIVE_CAM_FAILURES) {
      Serial.println("[Camera] Re-initializing camera after repeated capture errors...");
      gCam.recover();
    }
    gLed.setState(DeviceLedState::ERROR);
    return;
  }

  uint32_t nowMs = millis();
  if (!forceUpload && gDupGuard.isDuplicate(frame.sha256Hex, nowMs)) {
    Serial.println("[Camera] Duplicate frame detected within window; skipping upload.");
    gLed.setState(DeviceLedState::READY);
    return;
  }

  Serial.printf("[Camera] Captured %ux%u JPEG (%u bytes, sha256=%.12s...)\n",
                frame.width, frame.height,
                static_cast<unsigned>(frame.jpeg.size()),
                frame.sha256Hex.c_str());

  FrameUploadResult res = gApi.uploadFrameWithRetry(
      frame, commandId, MAX_UPLOAD_RETRIES, BACKOFF_BASE_MS, BACKOFF_MAX_MS);

  if (res.ok) {
    gDupGuard.recordUploaded(frame.sha256Hex, millis());
    Serial.printf("[IoT] Upload OK: session_id=%s status=%s\n",
                  res.sessionId.c_str(), res.jobStatus.c_str());
    DeviceLedState nextLed = ledStateFromJobStatus(res.jobStatus.c_str());
    if (nextLed == DeviceLedState::CAPTURING) {
      nextLed = DeviceLedState::AI_PROCESSING;
    }
    gLed.setState(nextLed);
    if (nextLed == DeviceLedState::AI_PROCESSING) {
      gAiProcessingUntilMs = millis() + 20000UL;
    }
  } else {
    Serial.printf("[IoT] Upload FAILED: %s\n", res.errorMessage.c_str());
    gLed.setState(DeviceLedState::ERROR);
  }
}

void handleRemoteCommands() {
  std::vector<RemoteCommand> cmds;
  if (!gApi.pollCommands(cmds)) {
    return;
  }

  for (const auto& cmd : cmds) {
    std::string idStr(cmd.commandId.c_str());
    if (gCmdDedup.hasProcessed(idStr)) {
      Serial.printf("[IoT] Skipping already-processed command_id=%s\n", cmd.commandId.c_str());
      continue;
    }
    gCmdDedup.markProcessed(idStr);

    if (cmd.commandType == "capture_frame" || cmd.commandType == "capture") {
      if (!cmd.resolution.isEmpty() || cmd.jpegQuality >= 10) {
        String targetRes = cmd.resolution.isEmpty() ? gCfg.cameraResolution : cmd.resolution;
        int targetQual = cmd.jpegQuality >= 10 ? cmd.jpegQuality : gCfg.jpegQuality;
        gCam.reconfigure(targetRes, targetQual);
      }
      executeCaptureAndUpload(cmd.commandId, true);
    } else if (cmd.commandType == "reboot") {
      Serial.println("[IoT] Remote reboot command received; restarting cleanly.");
      delay(250);
      ESP.restart();
    }
  }
}

void printStatusSummary() {
  const CameraStatus& st = gCam.status();
  Serial.println("=== FitSync ESP32-CAM Status ===");
  Serial.printf("Board:       %s (verified=%d)\n", FITSYNC_BOARD_NAME, FITSYNC_HARDWARE_VERIFIED);
  Serial.printf("Firmware:    %s\n", FITSYNC_FW_VERSION);
  Serial.printf("Device ID:   %s\n", gCfg.deviceIdentifier.c_str());
  Serial.printf("Registered:  %s (id=%s)\n", gApi.isRegistered() ? "YES" : "NO", gCfg.deviceId.c_str());
  Serial.printf("Wi-Fi:       %s (IP=%s RSSI=%d dBm)\n",
                WiFi.status() == WL_CONNECTED ? "CONNECTED" : "DISCONNECTED",
                WiFi.localIP().toString().c_str(), WiFi.RSSI());
  Serial.printf("API Server:  %s\n", gCfg.apiBaseUrl.c_str());
  Serial.printf("Camera:      %s (PSRAM=%s res=%s qual=%d pid=0x%X)\n",
                st.initialized ? "READY" : "ERROR",
                st.hasPsram ? "YES" : "NO",
                st.resolution.c_str(), st.jpegQuality, st.sensorPid);
  Serial.printf("Heap/PSRAM:  %u / %u bytes free\n", ESP.getFreeHeap(), ESP.getFreePsram());
  Serial.println("Commands: wifi <ssid> <pass> | server <url> | pair <code> | res <VGA|SVGA|XGA> | quality <10-63> | capture | status | reset");
}

void handleSerialCli() {
  if (!Serial.available()) return;
  String line = Serial.readStringUntil('\n');
  line.trim();
  if (line.isEmpty()) return;

  if (line == "status") {
    printStatusSummary();
  } else if (line == "capture") {
    executeCaptureAndUpload("", false);
  } else if (line == "reset") {
    gPrefs.clear();
    Serial.println("[CLI] NVS credentials cleared. Rebooting...");
    delay(300);
    ESP.restart();
  } else if (line.startsWith("wifi ")) {
    int sp = line.indexOf(' ', 5);
    if (sp > 5) {
      gCfg.wifiSsid = line.substring(5, sp);
      gCfg.wifiPassword = line.substring(sp + 1);
      gPrefs.putString("wifi_ssid", gCfg.wifiSsid);
      gPrefs.putString("wifi_pass", gCfg.wifiPassword);
      Serial.printf("[CLI] Saved Wi-Fi SSID '%s'. Reconnecting...\n", gCfg.wifiSsid.c_str());
      WiFi.disconnect(true);
      gLastWifiAttemptMs = 0;
    } else {
      Serial.println("[CLI] Usage: wifi <ssid> <password>");
    }
  } else if (line.startsWith("server ")) {
    gCfg.apiBaseUrl = line.substring(7);
    gCfg.apiBaseUrl.trim();
    gPrefs.putString("api_url", gCfg.apiBaseUrl);
    Serial.printf("[CLI] Saved FastAPI server URL: %s\n", gCfg.apiBaseUrl.c_str());
  } else if (line.startsWith("pair ")) {
    String code = line.substring(5);
    code.trim();
    attemptRegistration(code);
  } else if (line.startsWith("res ")) {
    String res = line.substring(4);
    res.trim();
    if (gCam.reconfigure(res, gCfg.jpegQuality)) {
      gCfg.cameraResolution = gCam.status().resolution;
      gPrefs.putString("cam_res", gCfg.cameraResolution);
      Serial.printf("[CLI] Camera resolution set to %s\n", gCfg.cameraResolution.c_str());
    } else {
      Serial.println("[CLI] Failed to update camera resolution.");
    }
  } else if (line.startsWith("quality ")) {
    int q = line.substring(8).toInt();
    if (q >= 10 && q <= 63 && gCam.reconfigure(gCfg.cameraResolution, q)) {
      gCfg.jpegQuality = q;
      gPrefs.putInt("cam_qual", q);
      Serial.printf("[CLI] JPEG quality set to %d\n", q);
    } else {
      Serial.println("[CLI] Quality must be between 10 and 63.");
    }
  } else {
    Serial.println("[CLI] Unknown command. Type 'status' for help.");
  }
}

}  // namespace

void setup() {
  Serial.begin(115200);
  delay(400);
  Serial.println("\n=== FitSync Module 4 ESP32-CAM Boot ===");

#if !FITSYNC_HARDWARE_VERIFIED
  Serial.println("[WARN] FITSYNC_HARDWARE_VERIFIED=0. Confirm your physical board model, flash, PSRAM, and GPIO pins in docs/module4/MODULE4_HARDWARE_SETUP.md.");
#endif

  gLed.begin(FITSYNC_ENABLE_STATUS_LEDS != 0);
  loadConfigFromNvs();
  gApi.configure(&gCfg, HTTP_CONNECT_TIMEOUT_MS, HTTP_REQUEST_TIMEOUT_MS);

  if (!gCam.begin(gCfg.cameraResolution, gCfg.jpegQuality)) {
    Serial.printf("[Camera] Init FAILED: %s\n", gCam.status().lastError.c_str());
    gLed.setState(DeviceLedState::ERROR);
  } else {
    Serial.printf("[Camera] Init OK (PSRAM=%s, res=%s, quality=%d)\n",
                  gCam.status().hasPsram ? "YES" : "NO",
                  gCam.status().resolution.c_str(),
                  gCam.status().jpegQuality);
  }

  connectWifiIfNeeded(millis());
  printStatusSummary();
}

void loop() {
  uint32_t nowMs = millis();
  handleSerialCli();
  gLed.tick(nowMs);

  connectWifiIfNeeded(nowMs);
  if (WiFi.status() != WL_CONNECTED) {
    delay(20);
    return;
  }

  if (!gApi.isRegistered() && !gPendingPairingCode.isEmpty()) {
    attemptRegistration(gPendingPairingCode);
  }

  if (gApi.isRegistered()) {
    if (nowMs - gLastHeartbeatMs >= HEARTBEAT_INTERVAL_MS) {
      gLastHeartbeatMs = nowMs;
      String serverJobStatus;
      bool hbOk = gApi.sendHeartbeat(gCam.status(), gLed.state(), serverJobStatus);
      if (!hbOk) {
        gLed.setState(DeviceLedState::ERROR);
      } else if (!serverJobStatus.isEmpty()) {
        gLed.setState(ledStateFromJobStatus(serverJobStatus.c_str()));
      } else if (gLed.state() == DeviceLedState::ERROR && gCam.status().initialized) {
        gLed.setState(DeviceLedState::READY);
      }
    }

    if (nowMs - gLastPollMs >= COMMAND_POLL_INTERVAL_MS) {
      gLastPollMs = nowMs;
      handleRemoteCommands();
    }
  }

  // Clear temporary AI_PROCESSING yellow hold if heartbeat did not extend it
  if (gLed.state() == DeviceLedState::AI_PROCESSING &&
      gAiProcessingUntilMs > 0 && nowMs >= gAiProcessingUntilMs) {
    gAiProcessingUntilMs = 0;
    gLed.setState(gCam.status().initialized ? DeviceLedState::READY : DeviceLedState::ERROR);
  }

  delay(20);
}
