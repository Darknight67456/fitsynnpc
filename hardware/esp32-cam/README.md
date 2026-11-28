# FitSync Module 4 — ESP32-CAM Firmware

ESP32-CAM firmware for the FitSync Smart Fashion & IoT Fitting Room.

> **Important:** The ESP32-CAM only captures and uploads validated JPEG frames, reports camera/system health, and drives optional status LEDs. Fashion-CLIP, SegFormer, Gemini, and CatVTON **never** run on the ESP32.

## Quickstart

1. **Verify your physical hardware first** using [`docs/module4/MODULE4_HARDWARE_SETUP.md`](../../docs/module4/MODULE4_HARDWARE_SETUP.md) (board model, flash size, PSRAM, and GPIO restrictions).
2. Copy the configuration template (never commit `include/fitsync_config.h`):
   ```bash
   cp include/fitsync_config.example.h include/fitsync_config.h
   ```
3. Edit `include/fitsync_config.h` with your 2.4 GHz Wi-Fi credentials, FastAPI server URL, and set `#define FITSYNC_HARDWARE_VERIFIED 1` once you confirm your board profile.
4. Build and flash with PlatformIO:
   ```bash
   # AI-Thinker ESP32-CAM (default profile)
   pio run -e ai_thinker_esp32_cam
   pio run -e ai_thinker_esp32_cam -t upload

   # Or Freenove ESP32-S3-CAM / Seeed XIAO ESP32S3 Sense
   pio run -e freenove_esp32_s3_cam -t upload
   pio run -e xiao_esp32s3_sense -t upload
   ```
5. Open the serial monitor (`115200` baud) and provision/pair without hardcoding secrets:
   ```text
   wifi MyHomeWiFi MyPassword
   server http://192.168.1.50:8000
   pair ABC123
   status
   ```

## Host-Side Unit Tests (No Hardware Required)

```bash
g++ -std=c++17 -Wall -Wextra -Werror test/test_device_logic.cpp -o /tmp/test_device_logic && /tmp/test_device_logic
```

## Security Notes

- Device credentials (`device_id`, scoped `device_token`) are persisted in ESP32 NVS (`Preferences`) — never embed Supabase service-role or Gemini API keys in firmware.
- Do **not** expose the optional local LAN preview server (`http://<esp32-ip>/preview`) to the public internet.
