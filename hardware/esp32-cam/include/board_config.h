#pragma once

// =============================================================================
// FitSync Module 4 — ESP32-CAM Board & GPIO Pin Profiles
//
// IMPORTANT HARDWARE VERIFICATION NOTICE:
// Before flashing to physical hardware, confirm:
//   1. Exact board model (AI-Thinker ESP32-CAM vs ESP32-S3-CAM vs XIAO ESP32S3)
//   2. Flash size (4 MB vs 8 MB / 16 MB) & PSRAM availability (QSPI vs OPI)
//   3. GPIO strapping-pin restrictions before attaching external status LEDs
//
// Once verified on your physical board, set FITSYNC_HARDWARE_VERIFIED to 1 in
// include/fitsync_config.h.
// =============================================================================

#ifndef FITSYNC_HARDWARE_VERIFIED
#define FITSYNC_HARDWARE_VERIFIED 0
#endif

// Default to AI-Thinker ESP32-CAM when no board macro is passed via build_flags
#if !defined(BOARD_AI_THINKER_ESP32_CAM) && \
    !defined(BOARD_FREENOVE_ESP32_S3_CAM) && \
    !defined(BOARD_XIAO_ESP32S3_SENSE)
#define BOARD_AI_THINKER_ESP32_CAM 1
#endif

#if defined(BOARD_AI_THINKER_ESP32_CAM)
  #define FITSYNC_BOARD_NAME      "AI-Thinker ESP32-CAM (OV2640)"
  // Camera DVP pinout (AI-Thinker standard)
  #define PWDN_GPIO_NUM           32
  #define RESET_GPIO_NUM          -1
  #define XCLK_GPIO_NUM           0
  #define SIOD_GPIO_NUM           26
  #define SIOC_GPIO_NUM           27
  #define Y9_GPIO_NUM             35
  #define Y8_GPIO_NUM             34
  #define Y7_GPIO_NUM             39
  #define Y6_GPIO_NUM             36
  #define Y5_GPIO_NUM             21
  #define Y4_GPIO_NUM             19
  #define Y3_GPIO_NUM             18
  #define Y2_GPIO_NUM             5
  #define VSYNC_GPIO_NUM          25
  #define HREF_GPIO_NUM           23
  #define PCLK_GPIO_NUM           22

  // Onboard red status LED (active LOW on AI-Thinker)
  #define PIN_ONBOARD_LED         33
  #define ONBOARD_LED_ACTIVE_LOW  1
  #define PIN_FLASH_LED           4   // High-power white LED (avoid continuous ON)

  // Optional 4 external status LEDs (SD card MUST be disabled/unmounted when used).
  // CAUTION:
  //   - GPIO 12 is MTDI strapping pin (must stay LOW at boot -> wire LED to GND via 330 Ohm resistor, active HIGH).
  //   - GPIO 2 is strapping pin (must stay LOW during flashing -> active HIGH LED to GND is safe).
  //   - Do NOT use GPIO 0 (boot mode/XCLK), GPIO 1/3 (UART0), or GPIO 4 (bright flash LED).
  #define PIN_LED_GREEN           14  // Connected & Ready
  #define PIN_LED_BLUE            13  // Capturing / Uploading
  #define PIN_LED_YELLOW          15  // AI Processing
  #define PIN_LED_RED             12  // Error / Disconnected (active HIGH to GND; LOW at boot)
  #define STATUS_LEDS_ACTIVE_LOW  0

#elif defined(BOARD_FREENOVE_ESP32_S3_CAM)
  #define FITSYNC_BOARD_NAME      "Freenove ESP32-S3-WROOM CAM"
  #define PWDN_GPIO_NUM           -1
  #define RESET_GPIO_NUM          -1
  #define XCLK_GPIO_NUM           15
  #define SIOD_GPIO_NUM           4
  #define SIOC_GPIO_NUM           5
  #define Y9_GPIO_NUM             16
  #define Y8_GPIO_NUM             17
  #define Y7_GPIO_NUM             18
  #define Y6_GPIO_NUM             12
  #define Y5_GPIO_NUM             10
  #define Y4_GPIO_NUM             8
  #define Y3_GPIO_NUM             9
  #define Y2_GPIO_NUM             11
  #define VSYNC_GPIO_NUM          6
  #define HREF_GPIO_NUM           7
  #define PCLK_GPIO_NUM           13

  #define PIN_ONBOARD_LED         2
  #define ONBOARD_LED_ACTIVE_LOW  0
  #define PIN_FLASH_LED           -1

  // Free GPIOs on Freenove ESP32-S3-WROOM (avoid GPIO 0, 3, 45, 46 strapping & 35-37 OPI PSRAM)
  #define PIN_LED_GREEN           41
  #define PIN_LED_BLUE            42
  #define PIN_LED_YELLOW          1
  #define PIN_LED_RED             2
  #define STATUS_LEDS_ACTIVE_LOW  0

#elif defined(BOARD_XIAO_ESP32S3_SENSE)
  #define FITSYNC_BOARD_NAME      "Seeed XIAO ESP32S3 Sense"
  #define PWDN_GPIO_NUM           -1
  #define RESET_GPIO_NUM          -1
  #define XCLK_GPIO_NUM           10
  #define SIOD_GPIO_NUM           40
  #define SIOC_GPIO_NUM           39
  #define Y9_GPIO_NUM             48
  #define Y8_GPIO_NUM             11
  #define Y7_GPIO_NUM             12
  #define Y6_GPIO_NUM             14
  #define Y5_GPIO_NUM             16
  #define Y4_GPIO_NUM             18
  #define Y3_GPIO_NUM             17
  #define Y2_GPIO_NUM             15
  #define VSYNC_GPIO_NUM          38
  #define HREF_GPIO_NUM           47
  #define PCLK_GPIO_NUM           13

  #define PIN_ONBOARD_LED         21
  #define ONBOARD_LED_ACTIVE_LOW  1
  #define PIN_FLASH_LED           -1

  // Free exposed pads D0..D3 -> GPIO 1, 2, 3, 4
  #define PIN_LED_GREEN           1
  #define PIN_LED_BLUE            2
  #define PIN_LED_YELLOW          3
  #define PIN_LED_RED             4
  #define STATUS_LEDS_ACTIVE_LOW  0
#endif
