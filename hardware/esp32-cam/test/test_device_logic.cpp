#include <cassert>
#include <cstdint>
#include <iostream>
#include <vector>

#include "../include/device_logic.h"

using namespace fitsync;

void test_backoff_bounds_and_growth() {
  uint32_t b0 = computeBackoffMs(0, 1000, 30000, 0);
  uint32_t b1 = computeBackoffMs(1, 1000, 30000, 0);
  uint32_t b2 = computeBackoffMs(2, 1000, 30000, 0);
  uint32_t bHigh = computeBackoffMs(12, 1000, 30000, 999);
  assert(b0 == 1000);
  assert(b1 == 2000);
  assert(b2 == 4000);
  assert(bHigh == 30000);
  uint32_t bJitter = computeBackoffMs(1, 1000, 30000, 250);
  assert(bJitter >= 2000 && bJitter <= 2400);
}

void test_jpeg_validation() {
  std::vector<uint8_t> good(1024, 0x42);
  good[0] = 0xFF;
  good[1] = 0xD8;
  good[1022] = 0xFF;
  good[1023] = 0xD9;
  assert(isValidJpegBuffer(good.data(), good.size()));

  // Trailing DMA zero padding after EOI should still pass
  good.push_back(0x00);
  good.push_back(0x00);
  assert(isValidJpegBuffer(good.data(), good.size()));

  // Corrupt SOI
  std::vector<uint8_t> badSoi = good;
  badSoi[0] = 0x00;
  assert(!isValidJpegBuffer(badSoi.data(), badSoi.size()));

  // Too small
  uint8_t tiny[4] = {0xFF, 0xD8, 0xFF, 0xD9};
  assert(!isValidJpegBuffer(tiny, sizeof(tiny)));
}

void test_command_deduplication() {
  CommandDeduplicator dedup(3);
  assert(!dedup.hasProcessed("cmd-1"));
  dedup.markProcessed("cmd-1");
  assert(dedup.hasProcessed("cmd-1"));
  dedup.markProcessed("cmd-2");
  dedup.markProcessed("cmd-3");
  dedup.markProcessed("cmd-4");  // evicts cmd-1
  assert(dedup.size() == 3);
  assert(!dedup.hasProcessed("cmd-1"));
  assert(dedup.hasProcessed("cmd-4"));
}

void test_duplicate_frame_guard() {
  DuplicateFrameGuard guard(10000);
  const std::string h1 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const std::string h2 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

  assert(!guard.isDuplicate(h1, 1000));
  guard.recordUploaded(h1, 1000);
  assert(guard.isDuplicate(h1, 5000));
  assert(!guard.isDuplicate(h2, 5000));
  assert(!guard.isDuplicate(h1, 12000));  // outside 10s window
}

void test_led_state_mapping() {
  assert(std::string(ledStateName(DeviceLedState::READY)) == "green");
  assert(std::string(ledStateName(DeviceLedState::CAPTURING)) == "blue");
  assert(std::string(ledStateName(DeviceLedState::AI_PROCESSING)) == "yellow");
  assert(std::string(ledStateName(DeviceLedState::ERROR)) == "red");

  assert(ledStateFromJobStatus("classifying") == DeviceLedState::AI_PROCESSING);
  assert(ledStateFromJobStatus("generating_recommendations") == DeviceLedState::AI_PROCESSING);
  assert(ledStateFromJobStatus("capturing") == DeviceLedState::CAPTURING);
  assert(ledStateFromJobStatus("completed") == DeviceLedState::READY);
  assert(ledStateFromJobStatus("failed") == DeviceLedState::ERROR);
}

int main() {
  test_backoff_bounds_and_growth();
  test_jpeg_validation();
  test_command_deduplication();
  test_duplicate_frame_guard();
  test_led_state_mapping();
  std::cout << "ALL 5 ESP32-CAM device_logic tests PASSED\n";
  return 0;
}
