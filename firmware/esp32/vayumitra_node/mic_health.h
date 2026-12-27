// Mic health check: pure C++, tested on a PC (tests/firmware/test_mic_health.cpp).
//
// A working INMP441 never outputs silence: even in a quiet room its own background hiss moves the
// 24-bit samples by a few hundred units. A mic whose sound-sensing part is damaged settles to
// almost exactly zero, with only occasional glitch spikes. We call a block "alive" when at least
// 30% of its samples are more than 16 units away from the block's median (spikes can't fake that).
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <vector>

// Speech detector that learns the room's background by itself (a fan, AC or traffic hum).
// Feed it the speech-band (300-3400 Hz) level of each 32 ms frame. It keeps a "floor" that drops
// quickly when the room gets quieter and rises only slowly (0.3 dB per second), so a few seconds
// of talking barely move it, but a fan that stays on is learned within about a minute.
// A frame counts as speech when it is at least marginDb above the floor and not whisper-quiet.
struct VoiceDetector {
  float marginDb = 10.0f;       // speech must stand this far above the background (measured: speech ~+20 dB, fan wobble a few dB)
  float minDb = 40.0f;          // ignore anything quieter than this (a silent room's own hiss)
  float risePerFrame = 0.01f;   // dB per 32 ms frame = 0.3 dB/s
  float fallRate = 0.2f;        // fraction of the gap closed per frame when it gets quieter
  float floorDb = NAN;

  bool update(float bandDb) {
    if (std::isnan(bandDb)) return false;
    if (std::isnan(floorDb)) floorDb = bandDb;
    bool voice = bandDb >= floorDb + marginDb && bandDb >= minDb;
    if (bandDb < floorDb) floorDb += (bandDb - floorDb) * fallRate;
    else floorDb += std::min(bandDb - floorDb, risePerFrame);
    return voice;
  }
};

// A-weighting: makes the sound level match what ears hear (and what "dBA" limits are written for).
// Without it, low rumble (fans, traffic, desk vibration) reads 10-20 dB too loud.
// The standard curve (IEC 61672) is four simple high-pass filters in a row, +2 dB so 1 kHz stays 0 dB.
struct AWeighting {
  float b[4], a[4], x1[4] = {0}, y1[4] = {0};

  explicit AWeighting(float rateHz) {
    const float cornerHz[4] = {20.6f, 20.6f, 107.7f, 737.9f};
    for (int i = 0; i < 4; i++) {
      float k = std::tan(3.14159265f * cornerHz[i] / rateHz);
      b[i] = 1.0f / (1.0f + k);
      a[i] = (1.0f - k) / (1.0f + k);
    }
  }

  float step(float x) {
    for (int i = 0; i < 4; i++) {
      float y = b[i] * (x - x1[i]) + a[i] * y1[i];
      x1[i] = x;
      y1[i] = y;
      x = y;
    }
    return x * 1.2589f;           // +2.0 dB
  }
};

inline bool micSamplesAlive(const int32_t* samples, int n) {
  if (samples == nullptr || n <= 0) return false;
  std::vector<int32_t> sorted(samples, samples + n);
  std::nth_element(sorted.begin(), sorted.begin() + n / 2, sorted.end());
  int32_t median = sorted[n / 2];
  int moving = 0;
  for (int i = 0; i < n; i++)
    if (std::abs(samples[i] - median) > 16) moving++;
  return moving * 10 >= n * 3;
}
