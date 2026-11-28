#pragma once

#include <cstddef>
#include <cstdint>
#include <cstring>
#include <string>
#include <vector>

namespace fitsync {

// Device operating states mapped to optional physical LEDs
enum class DeviceLedState {
  READY,          // Green: connected to Wi-Fi + registered + camera OK
  CAPTURING,      // Blue: capturing JPEG or uploading to FastAPI
  AI_PROCESSING,  // Yellow: FastAPI Fashion AI / Gemini processing active
  ERROR           // Red: Wi-Fi disconnected, camera error, auth failure
};

// Pure state -> LED color mapping (testable without hardware)
inline const char* ledStateName(DeviceLedState state) {
  switch (state) {
    case DeviceLedState::READY:         return "green";
    case DeviceLedState::CAPTURING:     return "blue";
    case DeviceLedState::AI_PROCESSING: return "yellow";
    case DeviceLedState::ERROR:         return "red";
  }
  return "red";
}

// Map FastAPI job state string to LED state
inline DeviceLedState ledStateFromJobStatus(const std::string& jobStatus) {
  if (jobStatus == "capturing" || jobStatus == "uploaded") {
    return DeviceLedState::CAPTURING;
  }
  if (jobStatus == "queued" || jobStatus == "classifying" ||
      jobStatus == "generating_recommendations") {
    return DeviceLedState::AI_PROCESSING;
  }
  if (jobStatus == "failed") {
    return DeviceLedState::ERROR;
  }
  return DeviceLedState::READY;
}

// Exponential backoff with bounded cap and deterministic jitter input (0..999)
inline uint32_t computeBackoffMs(uint8_t attempt,
                                 uint32_t baseMs = 1000,
                                 uint32_t maxMs = 30000,
                                 uint32_t jitterSeed = 0) {
  if (baseMs == 0) return 0;
  uint8_t shift = attempt > 10 ? 10 : attempt;
  uint64_t raw = static_cast<uint64_t>(baseMs) << shift;
  if (raw > maxMs) raw = maxMs;
  uint32_t jitterRange = static_cast<uint32_t>(raw / 5);  // up to +20% jitter
  uint32_t jitter = jitterRange > 0 ? (jitterSeed % (jitterRange + 1)) : 0;
  uint64_t total = raw + jitter;
  return static_cast<uint32_t>(total > maxMs ? maxMs : total);
}

// Validate basic JPEG binary integrity (SOI 0xFF 0xD8 ... EOI 0xFF 0xD9 and minimum size)
inline bool isValidJpegBuffer(const uint8_t* data, size_t len, size_t minBytes = 512,
                              size_t maxBytes = 2 * 1024 * 1024) {
  if (!data || len < minBytes || len > maxBytes) return false;
  if (data[0] != 0xFF || data[1] != 0xD8) return false;
  // Allow trailing null padding bytes that some OV2640 DMA buffers append after EOI
  size_t end = len;
  while (end > 2 && data[end - 1] == 0x00) {
    --end;
  }
  if (end < 4) return false;
  return data[end - 2] == 0xFF && data[end - 1] == 0xD9;
}

// Fixed-capacity ring buffer for idempotent command ID deduplication
class CommandDeduplicator {
 public:
  explicit CommandDeduplicator(size_t capacity = 32) : capacity_(capacity) {}

  bool hasProcessed(const std::string& commandId) const {
    if (commandId.empty()) return false;
    for (const auto& id : recent_) {
      if (id == commandId) return true;
    }
    return false;
  }

  void markProcessed(const std::string& commandId) {
    if (commandId.empty() || hasProcessed(commandId)) return;
    if (recent_.size() >= capacity_) {
      recent_.erase(recent_.begin());
    }
    recent_.push_back(commandId);
  }

  size_t size() const { return recent_.size(); }

 private:
  size_t capacity_;
  std::vector<std::string> recent_;
};

// Duplicate JPEG frame guard using SHA-256 hex digest + time window
class DuplicateFrameGuard {
 public:
  explicit DuplicateFrameGuard(uint32_t windowMs = 10000) : windowMs_(windowMs) {}

  bool isDuplicate(const std::string& sha256Hex, uint32_t nowMs) const {
    if (sha256Hex.empty() || lastHash_.empty()) return false;
    if (sha256Hex != lastHash_) return false;
    return (nowMs - lastUploadMs_) < windowMs_;
  }

  void recordUploaded(const std::string& sha256Hex, uint32_t nowMs) {
    lastHash_ = sha256Hex;
    lastUploadMs_ = nowMs;
  }

  const std::string& lastHash() const { return lastHash_; }

 private:
  uint32_t windowMs_;
  std::string lastHash_;
  uint32_t lastUploadMs_ = 0;
};

}  // namespace fitsync
