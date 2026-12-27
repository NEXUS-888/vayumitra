// Host tests for firmware/esp32/vayumitra_node/mic_health.h: does a block of mic samples contain a
// real signal, or is the mic's sound-sensing part dead (output stuck near zero plus glitch spikes)?
//
// Run: g++ -std=c++17 -Wall -I firmware/esp32/vayumitra_node tests/firmware/test_mic_health.cpp -o test_mic_health && ./test_mic_health
#include <cstdio>
#include <cstdlib>

#include "mic_health.h"

static int failures = 0, checks = 0;
#define CHECK(cond) do { checks++; if (!(cond)) { failures++; std::printf("  FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); } } while (0)

const int N = 512;

void test_quiet_healthy_mic_is_alive() {
  // A healthy INMP441 in a quiet room: background hiss of a few hundred units around a DC offset
  int32_t s[N];
  srand(1);
  for (int i = 0; i < N; i++) s[i] = -1200 + (rand() % 801) - 400;
  CHECK(micSamplesAlive(s, N));
}

void test_dead_mic_with_spikes_is_not_alive() {
  // What the faulty mic sent: almost all samples within +-6, a few glitch spikes of ~33000
  int32_t s[N];
  for (int i = 0; i < N; i++) s[i] = (i % 3 == 0) ? -6 : ((i % 3 == 1) ? 2 : 0);
  for (int i = 0; i < N; i += 40) s[i] = -33182;
  CHECK(!micSamplesAlive(s, N));
}

void test_all_zeros_is_not_alive() {
  int32_t s[N] = {0};
  CHECK(!micSamplesAlive(s, N));
}

void test_loud_sound_is_alive() {
  int32_t s[N];
  for (int i = 0; i < N; i++) s[i] = (i % 20 < 10) ? 50000 : -50000;
  CHECK(micSamplesAlive(s, N));
}

void test_empty_block_is_not_alive() {
  CHECK(!micSamplesAlive(nullptr, 0));
}

// ---- Voice detector: speech = speech-band level clearly above the room's own background ----
void test_steady_background_is_not_voice() {
  VoiceDetector v;
  int voiced = 0;
  for (int i = 0; i < 500; i++) voiced += v.update(60.0f + (i % 3) * 0.5f);   // fan hum, small wobble
  CHECK(voiced == 0);
}

void test_speech_above_background_is_voice() {
  VoiceDetector v;
  for (int i = 0; i < 200; i++) v.update(55.0f);                           // learn the background
  int voiced = 0;
  for (int i = 0; i < 60; i++) voiced += v.update(68.0f);                  // ~2 s of talking, +13 dB
  CHECK(voiced >= 55);
}

void test_floor_adapts_when_a_fan_turns_on() {
  VoiceDetector v;
  for (int i = 0; i < 200; i++) v.update(50.0f);
  for (int i = 0; i < 3000; i++) v.update(62.0f);                          // fan on: louder for ~90 s
  int voiced = 0;
  for (int i = 0; i < 100; i++) voiced += v.update(62.0f);
  CHECK(voiced == 0);                                                      // no longer counted as speech
}

void test_short_speech_barely_moves_the_floor() {
  VoiceDetector v;
  for (int i = 0; i < 200; i++) v.update(50.0f);
  for (int i = 0; i < 150; i++) v.update(65.0f);                           // ~5 s of talking
  CHECK(v.floorDb < 53.0f);
}

void test_floor_drops_quickly_when_room_gets_quieter() {
  VoiceDetector v;
  for (int i = 0; i < 200; i++) v.update(62.0f);
  for (int i = 0; i < 30; i++) v.update(48.0f);                            // fan switched off
  CHECK(v.floorDb < 50.0f);
}

void test_very_quiet_room_is_not_voice() {
  VoiceDetector v;
  for (int i = 0; i < 200; i++) v.update(20.0f);
  int voiced = 0;
  for (int i = 0; i < 50; i++) voiced += v.update(30.0f);                  // +10 dB but still whisper-quiet
  CHECK(voiced == 0);
}

// Gain of the A-weighting filter for a pure tone, in dB
static float aWeightDb(float hz) {
  AWeighting a(16000);
  double in = 0, out = 0;
  for (int i = 0; i < 32000; i++) {
    float x = std::sin(2 * 3.14159265f * hz * i / 16000), y = a.step(x);
    if (i >= 16000) { in += x * x; out += y * y; }      // skip the first second (filter settles)
  }
  return 10 * std::log10(out / in);
}

void test_a_weighting_matches_the_standard_curve() {
  // IEC 61672 A-weighting table: rumble counts far less than speech, as the ear hears it
  CHECK(std::fabs(aWeightDb(1000) - 0.0f) < 0.3f);
  CHECK(std::fabs(aWeightDb(500) - -3.2f) < 0.5f);
  CHECK(std::fabs(aWeightDb(200) - -10.9f) < 0.5f);
  CHECK(std::fabs(aWeightDb(100) - -19.1f) < 0.5f);
  CHECK(std::fabs(aWeightDb(50) - -30.2f) < 0.7f);
  CHECK(std::fabs(aWeightDb(4000) - 1.0f) < 1.3f);
}

int main() {
  test_a_weighting_matches_the_standard_curve();
  test_steady_background_is_not_voice();
  test_speech_above_background_is_voice();
  test_floor_adapts_when_a_fan_turns_on();
  test_short_speech_barely_moves_the_floor();
  test_floor_drops_quickly_when_room_gets_quieter();
  test_very_quiet_room_is_not_voice();
  test_quiet_healthy_mic_is_alive();
  test_dead_mic_with_spikes_is_not_alive();
  test_all_zeros_is_not_alive();
  test_loud_sound_is_alive();
  test_empty_block_is_not_alive();
  std::printf("%d checks, %d failed\n", checks, failures);
  return failures == 0 ? 0 : 1;
}
