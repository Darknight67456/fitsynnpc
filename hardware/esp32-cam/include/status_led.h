#pragma once

#include <Arduino.h>
#include "board_config.h"
#include "device_logic.h"

namespace fitsync {

class StatusLedController {
 public:
  void begin(bool enableExternalLeds) {
    externalEnabled_ = enableExternalLeds;

#if PIN_ONBOARD_LED >= 0
    pinMode(PIN_ONBOARD_LED, OUTPUT);
    writeOnboard(false);
#endif

    if (externalEnabled_) {
      initPin(PIN_LED_GREEN);
      initPin(PIN_LED_BLUE);
      initPin(PIN_LED_YELLOW);
      initPin(PIN_LED_RED);
    }
    setState(DeviceLedState::ERROR);
  }

  void setState(DeviceLedState state) {
    currentState_ = state;
    if (externalEnabled_) {
      writeExternal(PIN_LED_GREEN, state == DeviceLedState::READY);
      writeExternal(PIN_LED_BLUE, state == DeviceLedState::CAPTURING);
      writeExternal(PIN_LED_YELLOW, state == DeviceLedState::AI_PROCESSING);
      writeExternal(PIN_LED_RED, state == DeviceLedState::ERROR);
    }
    // Onboard LED stays steady ON in READY, blinks in ERROR/CAPTURING via tick()
    writeOnboard(state == DeviceLedState::READY);
  }

  void tick(uint32_t nowMs) {
    if (currentState_ == DeviceLedState::READY) {
      return;
    }
    uint32_t intervalMs = 500;
    if (currentState_ == DeviceLedState::CAPTURING) {
      intervalMs = 150;
    } else if (currentState_ == DeviceLedState::AI_PROCESSING) {
      intervalMs = 350;
    } else if (currentState_ == DeviceLedState::ERROR) {
      intervalMs = 800;
    }

    if (nowMs - lastBlinkMs_ >= intervalMs) {
      lastBlinkMs_ = nowMs;
      blinkOn_ = !blinkOn_;
      writeOnboard(blinkOn_);
    }
  }

  DeviceLedState state() const { return currentState_; }

 private:
  static void initPin(int pin) {
    if (pin >= 0) {
      pinMode(pin, OUTPUT);
      digitalWrite(pin, STATUS_LEDS_ACTIVE_LOW ? HIGH : LOW);
    }
  }

  static void writeExternal(int pin, bool on) {
    if (pin < 0) return;
    digitalWrite(pin, (on ^ (STATUS_LEDS_ACTIVE_LOW != 0)) ? HIGH : LOW);
  }

  static void writeOnboard(bool on) {
#if PIN_ONBOARD_LED >= 0
    digitalWrite(PIN_ONBOARD_LED, (on ^ (ONBOARD_LED_ACTIVE_LOW != 0)) ? HIGH : LOW);
#else
    (void)on;
#endif
  }

  bool externalEnabled_ = false;
  DeviceLedState currentState_ = DeviceLedState::ERROR;
  uint32_t lastBlinkMs_ = 0;
  bool blinkOn_ = false;
};

}  // namespace fitsync
