// INMP441 diagnostic: is the microphone alive, and does it hear sound?
//
// Part 1 (once, at boot): for 3 sample rates x pull resistor none/up/down on the data pin, prints
// per-channel statistics.
//   - A working mic DRIVES its data line, so the pull resistor does not change its channel's data.
//   - A mic that is asleep, unpowered or dead leaves the line floating, so the data follows the pull
//     (all zeros with pull-down, all ones = -1 with pull-up).
// Part 2 (forever): runs at 16 kHz WITHOUT stopping the clock and prints, every 0.5 s, the AC level
// (DC removed) of the mic's channel. After the start-up settling, a healthy INMP441 always shows its
// own background hiss (roughly 100-1000 units in a quiet room) and jumps when there is sound;
// a damaged sensing element settles to almost zero and does not react to sound.
// Same pins as the main firmware (SCK 26, WS 25, SD 33). SD is only ever an input: safe for the mic.
// After the test, flash vayumitra_node again.
#include <Arduino.h>
#include <ESP_I2S.h>
#include "driver/gpio.h"

const int SCK_PIN = 26, WS_PIN = 25, SD_PIN = 33;
I2SClass i2s;
static int32_t buf[2048];   // 1024 stereo pairs

struct Stats { long nz = 0, ones = 0; long mn = 0x7fffffff, mx = -0x7fffffff; double sum = 0, sq = 0; long n = 0; };

void runCase(uint32_t rate, const char* pull) {
  i2s.setPins(SCK_PIN, WS_PIN, -1, SD_PIN);
  if (!i2s.begin(I2S_MODE_STD, rate, I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_STEREO)) {
    Serial.printf("rate %lu: I2S start FAILED\n", (unsigned long)rate);
    return;
  }
  gpio_pullup_dis((gpio_num_t)SD_PIN);
  gpio_pulldown_dis((gpio_num_t)SD_PIN);
  if (!strcmp(pull, "up")) gpio_pullup_en((gpio_num_t)SD_PIN);
  if (!strcmp(pull, "down")) gpio_pulldown_en((gpio_num_t)SD_PIN);

  uint32_t until = millis() + 300;
  while (millis() < until) i2s.readBytes((char*)buf, sizeof(buf));

  Stats st[2];
  until = millis() + 500;
  while (millis() < until) {
    size_t got = i2s.readBytes((char*)buf, sizeof(buf));
    int pairs = got / 8;
    for (int i = 0; i < pairs; i++)
      for (int c = 0; c < 2; c++) {
        int32_t s = buf[2 * i + c] >> 8;                  // 24-bit sample
        Stats& t = st[c];
        if (s != 0) t.nz++;
        if (s == -1) t.ones++;
        if (s < t.mn) t.mn = s;
        if (s > t.mx) t.mx = s;
        t.sum += s; t.sq += (double)s * s; t.n++;
      }
  }
  i2s.end();
  for (int c = 0; c < 2; c++) {
    Stats& t = st[c];
    double mean = t.n ? t.sum / t.n : 0;
    double rms = t.n ? sqrt(fmax(0.0, t.sq / t.n - mean * mean)) : 0;
    Serial.printf("rate %5lu pull %-4s %s: nonzero %3ld%%  all-ones %3ld%%  min %8ld  max %8ld  ac-rms %9.1f\n",
                  (unsigned long)rate, pull, c == 0 ? "LEFT " : "RIGHT",
                  t.n ? t.nz * 100 / t.n : 0, t.n ? t.ones * 100 / t.n : 0, t.mn, t.mx, rms);
  }
}

void setup() {
  Serial.begin(115200);
  delay(500);
  Serial.println("\n=== PART 1: does the mic drive its data line? ===");
  const uint32_t rates[] = {16000, 32000, 44100};
  const char* pulls[] = {"none", "up", "down"};
  for (uint32_t r : rates)
    for (const char* p : pulls) runCase(r, p);

  Serial.println("=== PART 2: continuous 16 kHz, AC level of the LEFT channel every 0.5 s ===");
  i2s.setPins(SCK_PIN, WS_PIN, -1, SD_PIN);
  i2s.begin(I2S_MODE_STD, 16000, I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_STEREO);
}

static int32_t win[8192];
static uint32_t absv[8192];

int cmpU32(const void* a, const void* b) {
  uint32_t x = *(const uint32_t*)a, y = *(const uint32_t*)b;
  return x < y ? -1 : (x > y ? 1 : 0);
}

void loop() {
  // Collect 0.5 s of the LEFT channel, then report spike-proof statistics:
  // median distance from the window's median (p50), p90, p99 and max, plus how many samples are
  // "spikes" (far from the rest). A healthy mic in a quiet room: p50 roughly 100-500. Dead: ~0-10.
  int n = 0;
  uint32_t until = millis() + 500;
  while (millis() < until) {
    size_t got = i2s.readBytes((char*)buf, sizeof(buf));
    int pairs = got / 8;
    for (int i = 0; i < pairs && n < 8192; i++) win[n++] = buf[2 * i] >> 8;
  }
  if (n == 0) { Serial.println("no data"); return; }
  for (int i = 0; i < n; i++) absv[i] = (uint32_t)(win[i] + 0x40000000);   // shift to unsigned for sorting
  qsort(absv, n, sizeof(uint32_t), cmpU32);
  int32_t median = (int32_t)(absv[n / 2] - 0x40000000);
  for (int i = 0; i < n; i++) absv[i] = (uint32_t)abs(win[i] - median);
  qsort(absv, n, sizeof(uint32_t), cmpU32);
  uint32_t p50 = absv[n / 2], p90 = absv[n * 9 / 10], p99 = absv[n * 99 / 100], mx = absv[n - 1];
  int spikes = 0;
  for (int i = 0; i < n; i++) if (absv[i] > 20 * (p90 + 1)) spikes++;
  Serial.printf("t=%6.1fs  n %4d  median %8ld  |dev| p50 %6lu  p90 %6lu  p99 %7lu  max %8lu  spikes %d\n",
                millis() / 1000.0f, n, (long)median, (unsigned long)p50, (unsigned long)p90,
                (unsigned long)p99, (unsigned long)mx, spikes);
}
