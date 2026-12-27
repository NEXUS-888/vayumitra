// VayuMitra ESP32 sensor node (finale hardware).
//
// What it does:
//   1. SAFETY TASK (every 200 ms, highest priority): reads the MQ-2, runs the gas rule, and on an
//      alarm switches buzzer + red LED ON and LOCKS the fan. It never touches Wi-Fi or MQTT, so the
//      alarm works even if the network, the Raspberry Pi or the AI is down.
//   2. MIC TASK: reads the INMP441 all the time and keeps a running sound level and speech share.
//      No audio is stored or sent, only two numbers every 5 s.
//   3. MAIN LOOP: Wi-Fi + MQTT, DHT11, window switch, publishing, fan commands from Node-RED.
//
// Topics (same as the Python edge, see edge/config.py):
//   vayumitra/<room>/gas        1 per second   {gas_rs_r0, alarm}
//   vayumitra/<room>/safety     on change      {alarm, fan_locked, latency_ms, steps, ...}  (retained)
//   vayumitra/<room>/actuators  on change + 5 s {buzzer, led, fan_on, fan_locked}           (retained)
//   vayumitra/<room>/esp32      every 5 s      raw readings; the Pi adds simulated CO2 / PM2.5
//   vayumitra/<room>/cmd/fan    subscribed     {"on": true, "duration_min": 10}
//   vayumitra/<room>/cmd/sim    subscribed     {"gas_rs_r0": 0.5} simulated gas from the Test Lab, null = stop
//
// Board: "ESP32 Dev Module" (esp32 by Espressif Systems, core 3.x).
// Libraries: PubSubClient (Nick O'Leary), ArduinoJson 7 (Benoit Blanchon),
//            DHT sensor library + Adafruit Unified Sensor (Adafruit).
// Serial monitor at 115200 baud. Type: status | portal | wifi | wifi_drop | wifi_reset | mqtt <ip> | cal | uncal | mic | switch | fan | led | test
#include <Arduino.h>
#include <WiFi.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <DHT.h>
#include <ESP_I2S.h>
#include <Preferences.h>
#include <time.h>
#include "esp_timer.h"

#include "config.h"
#include "gas_rule.h"
#include "mic_health.h"
#include "wifi_portal.h"

#if __has_include("secrets.h")
#include "secrets.h"
#else
#error "Copy secrets.example.h to secrets.h and fill in your Wi-Fi and Raspberry Pi address."
#endif

// ---------------------------------------------------------------------------------------------
// Shared state. The safety task and the main loop both touch these, so every access is inside
// a critical section (a tiny lock that also works across the ESP32's two cores).
// ---------------------------------------------------------------------------------------------
portMUX_TYPE stateLock = portMUX_INITIALIZER_UNLOCKED;
GasRule rule;
FanGate fan;
bool buzzerOn = false;
bool redOn = false;
float gasMv = 0;               // MQ-2 output voltage (before the divider)
float gasRatio = NAN;          // Rs/R0, NAN while warming up / not calibrated / unplugged
float gasSeen = NAN;           // what the alarm rule got: gasRatio, or worse if gas is being simulated
SimGas simGas;                 // Test Lab only
bool alarmSimulated = false;   // the alarm that is on now was raised by simulated gas only
float latencyMs = NAN;         // first sample past the threshold -> buzzer ON
bool safetyChanged = true;     // tells the loop to publish a safety message (fire-and-forget)
float gasV0Mv = 0;             // clean-air calibration voltage (saved in flash)
bool calibrating = false;
double calSum = 0;
int calCount = 0;
bool calDone = false;

portMUX_TYPE micLock = portMUX_INITIALIZER_UNLOCKED;
double micEnergy = 0;          // sum of frame energies since the last telemetry message
int micFrames = 0;
int micVoiceFrames = 0;
bool micOk = false;
int micAliveFrames = 0;        // frames with a real signal since the last telemetry message
float micBandDb = NAN;         // speech-band level of the last frame (dB)
float micFloorDb = NAN;        // background level the voice detector has learned (dB)
float micBandHist[512];        // speech-band level of recent frames, for the `mic` command
int micBandCount = 0;          // frames stored since the last `mic` command (max 512)
int micNonZero[2] = {0, 0};    // wiring check (`mic` command): non-zero samples per channel, last frame
int32_t micPeak[2] = {0, 0};   // and the biggest raw value per channel
int micChannel = -1;           // which channel carries the sound (0 = left, 1 = right)
int micPeakIdx = 0;            // where in the frame the peak sample was
int32_t micRaw[6] = {0};      // first raw samples of the last frame
float micDiagMaxDb = -999;     // since the last `mic` command: loudest frame
double micDiagShareSum = 0;    // ...and the average speech-band share of loud (>= 45 dB) frames
int micDiagLoud = 0;
uint32_t micBusyUs = 0;         // CPU time the mic task used since the last telemetry message

DHT dht(PIN_DHT, DHT11);
I2SClass i2s;
Preferences prefs;
WiFiClient wifiClient;
PubSubClient mqtt(wifiClient);
String topicBase = String("vayumitra/") + ROOM_ID;

uint64_t nowUs() { return (uint64_t)esp_timer_get_time(); }
bool warmingUp() { return nowUs() < (uint64_t)GAS_WARMUP_S * 1000000ULL; }

// =============================================================================================
// 1. SAFETY TASK: the only hard-coded rule. Runs on its own, every 200 ms.
// =============================================================================================
float readGasMv() {
  uint32_t sum = 0;
  for (int i = 0; i < GAS_ADC_READS; i++) sum += analogReadMilliVolts(PIN_GAS_ADC);
  float pinMv = (float)sum / GAS_ADC_READS;
  return pinMv * (GAS_DIVIDER_TOP_OHM + GAS_DIVIDER_BOTTOM_OHM) / GAS_DIVIDER_BOTTOM_OHM;
}

void safetyTask(void*) {
  TickType_t wake = xTaskGetTickCount();
  for (;;) {
    float mv = readGasMv();
    uint64_t t = nowUs();

    portENTER_CRITICAL(&stateLock);
    float ratio = warmingUp() ? NAN : rsR0FromMv(mv, gasV0Mv, GAS_SUPPLY_MV);
    float seen = simGas.worst(ratio, t);
    GasRule::Result r = rule.onSample(seen, t);
    bool realGas = !isnan(ratio) && ratio < rule.alarmBelow;
    if (r == GasRule::ALARM_ON) alarmSimulated = !realGas;
    if (rule.alarm && alarmSimulated && realGas) { alarmSimulated = false; safetyChanged = true; }   // now it is real
    if (r == GasRule::ALARM_ON) {
      // Local actions first, in this order. The fan is NOT switched, only frozen.
      digitalWrite(PIN_BUZZER, HIGH);
      uint64_t buzzerUs = nowUs();
      digitalWrite(PIN_LED_RED, HIGH);
      digitalWrite(PIN_LED_GREEN, LOW);
      fan.locked = true;
      buzzerOn = redOn = true;
      latencyMs = (buzzerUs - rule.firstCrossUs) / 1000.0f;
      safetyChanged = true;
    } else if (r == GasRule::ALARM_OFF) {
      digitalWrite(PIN_BUZZER, LOW);
      digitalWrite(PIN_LED_RED, LOW);
      fan.locked = false;
      buzzerOn = redOn = false;
      safetyChanged = true;
    }
    gasMv = mv;
    gasRatio = ratio;
    gasSeen = seen;
    if (calibrating && !calDone) {           // clean-air calibration: average 10 s of readings
      calSum += mv;
      if (++calCount >= GAS_CAL_SAMPLES) calDone = true;
    }
    portEXIT_CRITICAL(&stateLock);

    vTaskDelayUntil(&wake, pdMS_TO_TICKS(GAS_PERIOD_MS));
  }
}

// =============================================================================================
// 2. MIC TASK: sound level + how much of the sound is in the speech band (300-3400 Hz).
// =============================================================================================
void micTask(void*) {
  // Read BOTH channels (stereo) and use the one that carries sound. The INMP441 talks on one
  // channel (L/R pin to GND = left), but the original ESP32 can report it on either side, so
  // picking it automatically avoids a classic "mic reads only zeros" problem.
  i2s.setPins(PIN_MIC_SCK, PIN_MIC_WS, -1, PIN_MIC_SD);
  if (!i2s.begin(I2S_MODE_STD, MIC_RATE_HZ, I2S_DATA_BIT_WIDTH_32BIT, I2S_SLOT_MODE_STEREO)) {
    Serial.println("MIC: I2S start failed. Check INMP441 wiring (L/R must go to GND).");
    vTaskDelete(nullptr);
  }
  static int32_t buf[MIC_FRAME_SAMPLES * 2];   // left, right, left, right, ...
  const float dt = 1.0f / MIC_RATE_HZ;
  const float hpA = 1.0f / (1.0f + 2 * PI * 300.0f * dt);          // 300 Hz high-pass
  const float lpA = (2 * PI * 3400.0f * dt) / (1.0f + 2 * PI * 3400.0f * dt);   // 3400 Hz low-pass
  float dcX = 0, dcY = 0, hpX = 0, hpY = 0, lpY = 0;

  for (;;) {
    size_t got = i2s.readBytes((char*)buf, sizeof(buf));
    int n = got / (2 * sizeof(int32_t));        // stereo pairs
    if (n == 0) continue;
    uint64_t busyFrom = nowUs();

    // Which channel has the signal? (the silent one is all zeros or a constant)
    int nonZero[2] = {0, 0};
    int32_t peak[2] = {0, 0};
    int peakIdx[2] = {0, 0};
    double mean[2] = {0, 0}, var[2] = {0, 0};
    for (int i = 0; i < n; i++)
      for (int c = 0; c < 2; c++) {
        int32_t s = buf[2 * i + c] >> 8;
        if (s != 0) nonZero[c]++;
        if (abs(s) > peak[c]) { peak[c] = abs(s); if (c == 0) peakIdx[0] = i; else peakIdx[1] = i; }
        mean[c] += s;
      }
    for (int c = 0; c < 2; c++) mean[c] /= n;
    for (int i = 0; i < n; i++)
      for (int c = 0; c < 2; c++) {
        double d = (buf[2 * i + c] >> 8) - mean[c];
        var[c] += d * d;
      }
    int ch = var[1] > var[0] ? 1 : 0;
    static int32_t chan[MIC_FRAME_SAMPLES];      // the mic's channel on its own, for the health check
    for (int i = 0; i < n; i++) chan[i] = buf[2 * i + ch] >> 8;
    bool alive = micSamplesAlive(chan, n);

    static int startupFrames = 0;
    bool settling = startupFrames < MIC_RATE_HZ / MIC_FRAME_SAMPLES;   // first ~1 s: filters settle
    if (settling) startupFrames++;

    static AWeighting weigh(MIC_RATE_HZ);
    float total = 0, band = 0, heard = 0;       // heard = A-weighted energy, for the dBA number
    for (int i = 0; i < n; i++) {
      float x = (buf[2 * i + ch] >> 8) / 8388608.0f;   // 24-bit sample -> -1..1
      float y = x - dcX + 0.995f * dcY;           // remove the DC offset
      dcX = x; dcY = y;
      float h = hpA * (hpY + y - hpX);            // speech band = high-pass then low-pass
      hpX = y; hpY = h;
      lpY = lpY + lpA * (h - lpY);
      total += y * y;
      band += lpY * lpY;
      float w = weigh.step(x);
      heard += w * w;
    }
    double meanEnergy = heard / n;
    float frameDb = 10.0f * log10f((float)meanEnergy + 1e-12f) + MIC_DBFS_TO_DB + MIC_CAL_DB;
    // Speech = the speech band clearly above the room's own background (learned by VoiceDetector)
    float bandDb = 10.0f * log10f((float)(band / n) + 1e-12f) + MIC_DBFS_TO_DB + MIC_CAL_DB;
    static VoiceDetector detector;
    bool voice = (!settling && alive) ? detector.update(bandDb) : false;

    portENTER_CRITICAL(&micLock);
    if (!settling) {                            // ignore the start-up blip
      micEnergy += meanEnergy;
      micFrames++;
      if (voice) micVoiceFrames++;
      if (alive) micAliveFrames++;
    }
    micOk = true;
    for (int c = 0; c < 2; c++) { micNonZero[c] = nonZero[c]; micPeak[c] = peak[c]; }
    micChannel = ch;
    micBandDb = bandDb;
    if (!settling && alive) micBandHist[(micBandCount++) % 512] = bandDb;
    micFloorDb = detector.floorDb;
    micPeakIdx = peakIdx[ch];
    for (int k = 0; k < 6; k++) micRaw[k] = buf[2 * k + ch] >> 8;
    micBusyUs += (uint32_t)(nowUs() - busyFrom);
    if (!settling) {
      if (frameDb > micDiagMaxDb) micDiagMaxDb = frameDb;
      if (frameDb >= 45.0f && total > 0) { micDiagShareSum += band / total; micDiagLoud++; }
    }
    portEXIT_CRITICAL(&micLock);
  }
}

// =============================================================================================
// 3. MAIN LOOP helpers: fan, MQTT, publishing.
// =============================================================================================
uint32_t fanOffAtMs = 0;           // 0 = no timer

// The single door to the fan. Refused while a gas alarm has it locked.
bool setFan(bool on, const char* source) {
  portENTER_CRITICAL(&stateLock);
  bool ok = fan.request(on);
  if (ok) digitalWrite(PIN_FAN, fan.on ? HIGH : LOW);
  portEXIT_CRITICAL(&stateLock);
  Serial.printf("fan %s from %s: %s\n", on ? "ON" : "OFF", source, ok ? "done" : "REFUSED (fan locked)");
  return ok;
}

void isoTime(JsonDocument& doc) {
  time_t t = time(nullptr);
  if (t < 1700000000) return;      // clock not set yet (no internet for NTP): leave "ts" out
  struct tm g;
  gmtime_r(&t, &g);
  char s[25];
  strftime(s, sizeof(s), "%Y-%m-%dT%H:%M:%SZ", &g);
  doc["ts"] = s;
}

void publishJson(const String& topic, JsonDocument& doc, bool retained) {
  if (!mqtt.connected()) return;   // fire-and-forget: no network, no problem
  char buf[1024];
  size_t n = serializeJson(doc, buf, sizeof(buf));
  mqtt.publish(topic.c_str(), (const uint8_t*)buf, n, retained);
}

void setNumberOrNull(JsonDocument& doc, const char* key, float v, int decimals) {
  if (isnan(v)) doc[key] = nullptr;
  else doc[key] = roundf(v * powf(10, decimals)) / powf(10, decimals);
}

void publishSafety() {
  portENTER_CRITICAL(&stateLock);
  bool alarm = rule.alarm, locked = fan.locked, on = fan.on;
  float ratio = gasSeen, lat = latencyMs;
  bool sim = alarm && alarmSimulated;
  portEXIT_CRITICAL(&stateLock);

  JsonDocument doc;
  isoTime(doc);
  doc["room"] = ROOM_ID;
  doc["source"] = "esp32";
  doc["alarm"] = alarm;
  doc["simulated"] = sim;
  setNumberOrNull(doc, "gas_rs_r0", ratio, 3);
  doc["fan_locked"] = locked;
  doc["fan_on"] = on;
  setNumberOrNull(doc, "latency_ms", lat, 1);
  JsonArray steps = doc["steps"].to<JsonArray>();
  if (alarm) for (const char* s : SAFETY_STEPS) steps.add(s);
  doc["helpline"] = LPG_HELPLINE;
  publishJson(topicBase + "/safety", doc, true);
}

void publishActuators() {
  portENTER_CRITICAL(&stateLock);
  bool b = buzzerOn, l = redOn, on = fan.on, locked = fan.locked;
  portEXIT_CRITICAL(&stateLock);
  JsonDocument doc;
  isoTime(doc);
  doc["room"] = ROOM_ID;
  doc["buzzer"] = b;
  doc["led"] = l;
  doc["fan_on"] = on;
  doc["fan_locked"] = locked;
  publishJson(topicBase + "/actuators", doc, true);
}

void publishGas() {
  portENTER_CRITICAL(&stateLock);
  float ratio = gasSeen;
  bool alarm = rule.alarm, sim = simGas.active(nowUs()) && gasSeen != gasRatio;
  portEXIT_CRITICAL(&stateLock);
  JsonDocument doc;
  isoTime(doc);
  doc["room"] = ROOM_ID;
  setNumberOrNull(doc, "gas_rs_r0", ratio, 3);
  doc["alarm"] = alarm;
  doc["simulated"] = sim;
  publishJson(topicBase + "/gas", doc, false);
}

bool windowOpen() {
  bool low = digitalRead(PIN_WINDOW) == LOW;
  return WINDOW_OPEN_WHEN_LOW ? low : !low;
}

float micLoadPct = 0;              // share of one CPU core the microphone maths needs

void publishTelemetry() {
  float t = dht.readTemperature();
  float h = dht.readHumidity();

  portENTER_CRITICAL(&micLock);
  double e = micEnergy; int frames = micFrames, voiced = micVoiceFrames, aliveFrames = micAliveFrames;
  micEnergy = 0; micFrames = 0; micVoiceFrames = 0; micAliveFrames = 0;
  uint32_t busyUs = micBusyUs; micBusyUs = 0;
  portEXIT_CRITICAL(&micLock);
  // mic_ok = the mic is sending real sound (not just zeros and glitches) in most frames.
  // If not, we send no noise numbers at all rather than numbers made from glitches.
  bool mOk = frames > 0 && aliveFrames * 2 >= frames;
  float noiseDb = mOk ? 10.0f * log10f((float)(e / frames) + 1e-12f) + MIC_DBFS_TO_DB + MIC_CAL_DB : NAN;
  float voiceRatio = mOk ? (float)voiced / frames : NAN;

  portENTER_CRITICAL(&stateLock);
  float ratio = gasRatio, mv = gasMv;
  portEXIT_CRITICAL(&stateLock);

  JsonDocument doc;
  isoTime(doc);
  doc["room"] = ROOM_ID;
  setNumberOrNull(doc, "temp_c", t, 1);
  setNumberOrNull(doc, "rh_pct", h, 0);
  setNumberOrNull(doc, "noise_db", noiseDb, 1);
  setNumberOrNull(doc, "voice_ratio", voiceRatio, 2);
  doc["window_open"] = windowOpen();
  setNumberOrNull(doc, "gas_rs_r0", ratio, 3);
  doc["gas_mv"] = (int)mv;
  doc["gas_warming_up"] = warmingUp();
  doc["gas_calibrated"] = gasV0Mv > 0;
  doc["mic_ok"] = mOk;
  doc["rssi"] = WiFi.RSSI();
  doc["chip_c"] = (int)temperatureRead();     // the ESP32's own temperature: good for trends, +-10 C absolute
  doc["uptime_s"] = (uint32_t)(nowUs() / 1000000ULL);
  publishJson(topicBase + "/esp32", doc, false);

  static uint64_t lastUs = 0;
  uint64_t us = nowUs();
  micLoadPct = lastUs ? 100.0f * busyUs / (float)(us - lastUs) : 0;
  lastUs = us;

  Serial.printf("T %.1f C  RH %.0f%%  noise %.1f dBA  voice %.2f%s  window %s  gas %.0f mV  Rs/R0 %.2f%s  %s\n",
                t, h, noiseDb, voiceRatio, (frames > 0 && !mOk) ? " (MIC FAULT: no sound signal)" : "",
                windowOpen() ? "open" : "shut", mv, ratio,
                warmingUp() ? " (warming up)" : "", mqtt.connected() ? "MQTT ok" : "MQTT offline");
}

// Simulated gas from the Test Lab. The alarm rule still decides, and real gas always counts too.
void onSimulatedGas(JsonDocument& doc) {
  if (!LAB_SIMULATION) return;
  bool isNumber = doc["gas_rs_r0"].is<float>();
  float value = doc["gas_rs_r0"] | 0.0f;
  portENTER_CRITICAL(&stateLock);
  if (isNumber) simGas.set(value, nowUs(), SIM_GAS_VALID_MS * 1000ULL);
  else simGas.stop();
  portEXIT_CRITICAL(&stateLock);
}

void onMqttMessage(char* topic, byte* payload, unsigned int length) {
  JsonDocument doc;
  if (deserializeJson(doc, payload, length)) return;      // ignore anything that isn't JSON
  if (String(topic) == topicBase + "/cmd/sim") { onSimulatedGas(doc); return; }
  if (String(topic) != topicBase + "/cmd/fan") return;
  if (!doc["on"].is<bool>()) return;
  bool on = doc["on"];
  bool ok = setFan(on, doc["source"] | "node-red");
  float minutes = doc["duration_min"] | 0.0f;
  if (ok && on && minutes > 0) fanOffAtMs = millis() + (uint32_t)(minutes * 60000);
  if (ok && !on) fanOffAtMs = 0;
  publishActuators();
}

uint32_t lastMqttTry = 0;
void keepMqttConnected() {
  if (WiFi.status() != WL_CONNECTED || mqtt.connected()) return;
  if (millis() - lastMqttTry < 5000) return;             // try every 5 s, never spin
  lastMqttTry = millis();
  String id = String("vayumitra-esp32-") + ROOM_ID;
  String will = String("{\"room\":\"") + ROOM_ID + "\",\"online\":false}";
  bool ok = (WifiPortal::active.mqttUser.length() > 0)
                ? mqtt.connect(id.c_str(), WifiPortal::active.mqttUser.c_str(), WifiPortal::active.mqttPass.c_str(),
                               (topicBase + "/node").c_str(), 0, true, will.c_str())
                : mqtt.connect(id.c_str(), (topicBase + "/node").c_str(), 0, true, will.c_str());
  if (ok) {
    Serial.println("MQTT connected");
    mqtt.subscribe((topicBase + "/cmd/fan").c_str());
    if (LAB_SIMULATION) mqtt.subscribe((topicBase + "/cmd/sim").c_str());
    String hello = String("{\"room\":\"") + ROOM_ID + "\",\"online\":true,\"sim_gas\":" + (LAB_SIMULATION ? "true" : "false") + "}";
    mqtt.publish((topicBase + "/node").c_str(), hello.c_str(), true);
    publishSafety();                                       // refresh the retained state
    publishActuators();
  } else {
    Serial.printf("MQTT not reachable at %s:%u (state %d). Safety still works.\n",
                  WifiPortal::mqttHostBuf, WifiPortal::active.mqttPort, mqtt.state());
  }
}

// ---- Serial commands: status | cal | test ----
void startCalibration() {
  portENTER_CRITICAL(&stateLock);
  calibrating = true; calDone = false; calSum = 0; calCount = 0;
  portEXIT_CRITICAL(&stateLock);
  Serial.println("GAS: calibrating in clean air for 10 s. Keep gas and lighters away.");
}

uint32_t nextAutoCalMs = 0;        // when to retry auto-calibration after a rejected attempt

void finishCalibrationIfDone() {
  portENTER_CRITICAL(&stateLock);
  bool done = calibrating && calDone;
  float v0 = done ? (float)(calSum / calCount) : 0;
  bool valid = done && calibrationLooksValid(v0, GAS_SUPPLY_MV);
  if (done) calibrating = false;
  if (valid) gasV0Mv = v0;
  portEXIT_CRITICAL(&stateLock);
  if (!done) return;
  if (valid) {
    prefs.putFloat("v0_mv", v0);
    Serial.printf("GAS: calibrated. Clean-air voltage %.0f mV saved (this now reads Rs/R0 = 9.8).\n", v0);
  } else {
    Serial.printf("GAS: calibration REJECTED: %.0f mV is not a clean-air reading. Is the MQ-2 connected "
                  "(AO -> divider -> GPIO34)? Nothing saved; retrying in 60 s.\n", v0);
    nextAutoCalMs = millis() + 60000;
  }
}

void selfTest() {
  portENTER_CRITICAL(&stateLock);
  bool alarm = rule.alarm, locked = fan.locked;
  portEXIT_CRITICAL(&stateLock);
  if (alarm || locked) { Serial.println("TEST skipped: gas alarm active."); return; }
  Serial.println("TEST: buzzer + red LED 0.3 s, then fan 2 s");
  digitalWrite(PIN_BUZZER, HIGH); digitalWrite(PIN_LED_RED, HIGH);
  delay(300);
  portENTER_CRITICAL(&stateLock);
  if (!rule.alarm) { digitalWrite(PIN_BUZZER, LOW); digitalWrite(PIN_LED_RED, LOW); }  // never silence a real alarm
  portEXIT_CRITICAL(&stateLock);
  bool wasOn = fan.on;
  setFan(true, "self-test");
  delay(2000);
  setFan(wasOn, "self-test");
}

void handleSerial() {
  if (!Serial.available()) return;
  String cmd = Serial.readStringUntil('\n');
  cmd.trim();
  if (cmd == "cal") {
    if (warmingUp()) Serial.println("GAS: still warming up, wait until 2 minutes after power-on.");
    else startCalibration();
  } else if (cmd == "uncal") {
    portENTER_CRITICAL(&stateLock);
    gasV0Mv = 0;
    portEXIT_CRITICAL(&stateLock);
    prefs.remove("v0_mv");
    nextAutoCalMs = millis() + 60000;
    Serial.println("GAS: calibration erased. Auto-calibration retries in 60 s (after warm-up).");
  } else if (cmd == "mic") {                 // wiring check: raw microphone signal
    portENTER_CRITICAL(&micLock);
    int nzL = micNonZero[0], nzR = micNonZero[1], ch = micChannel;
    int32_t pL = micPeak[0], pR = micPeak[1];
    portEXIT_CRITICAL(&micLock);
    Serial.printf("MIC: left %d/%d non-zero (peak %ld), right %d/%d non-zero (peak %ld), using %s\n",
                  nzL, MIC_FRAME_SAMPLES, (long)pL, nzR, MIC_FRAME_SAMPLES, (long)pR,
                  ch < 0 ? "nothing yet" : (ch == 0 ? "left" : "right"));
    if (nzL == 0 && nzR == 0) Serial.println("MIC: only zeros. Check SD -> GPIO33, SCK -> 26, WS -> 25, VDD -> 3.3 V, soldered pins.");
    portENTER_CRITICAL(&micLock);
    int pIdx = micPeakIdx; int32_t r[6]; for (int k = 0; k < 6; k++) r[k] = micRaw[k];
    float maxDb = micDiagMaxDb; int loud = micDiagLoud; double share = loud ? micDiagShareSum / loud : 0;
    micDiagMaxDb = -999; micDiagShareSum = 0; micDiagLoud = 0;
    portEXIT_CRITICAL(&micLock);
    Serial.printf("MIC: peak at sample %d; first samples %ld %ld %ld %ld %ld %ld\n", pIdx,
                  (long)r[0], (long)r[1], (long)r[2], (long)r[3], (long)r[4], (long)r[5]);
    Serial.printf("MIC: since last check: loudest frame %.1f dB, %d loud frames, avg speech-band share %.2f\n",
                  maxDb, loud, share);
    portENTER_CRITICAL(&micLock);
    float bDb = micBandDb, fDb = micFloorDb;
    portEXIT_CRITICAL(&micLock);
    Serial.printf("MIC: speech band now %.1f dB, learned background %.1f dB\n", bDb, fDb);
    static float sorted[512];
    portENTER_CRITICAL(&micLock);
    int cnt = micBandCount < 512 ? micBandCount : 512;
    for (int k = 0; k < cnt; k++) sorted[k] = micBandHist[k];
    micBandCount = 0;
    portEXIT_CRITICAL(&micLock);
    if (cnt > 10) {
      std::sort(sorted, sorted + cnt);
      Serial.printf("MIC: speech band over %d frames: p10 %.1f  p25 %.1f  p50 %.1f  p75 %.1f  p90 %.1f dB\n", cnt,
                    sorted[cnt / 10], sorted[cnt / 4], sorted[cnt / 2], sorted[cnt * 3 / 4], sorted[cnt * 9 / 10]);
    }
  } else if (cmd == "switch") {              // wiring check: print every window-switch change for 15 s
    bool last = windowOpen();
    int changes = 0;
    Serial.printf("SWITCH: watching for 15 s, now %s. Slide it back and forth.\n", last ? "OPEN" : "SHUT");
    uint32_t until = millis() + 15000;
    while ((int32_t)(millis() - until) < 0) {
      bool now = windowOpen();
      if (now != last) {
        last = now;
        changes++;
        Serial.printf("SWITCH: -> %s\n", now ? "OPEN" : "SHUT");
      }
      delay(20);                             // also ignores contact bounce
    }
    Serial.printf("SWITCH: done, %d change(s) seen.\n", changes);
  } else if (cmd == "fan") {                 // wiring check: fan only, 5 s (refused while a gas alarm locks it)
    bool wasOn = fan.on;
    if (setFan(true, "serial")) {
      delay(5000);
      setFan(wasOn, "serial");
    }
  } else if (cmd == "led") {                 // wiring check: red LED only, no buzzer
    Serial.println("LED: red LED blinks 5 times");
    for (int i = 0; i < 5; i++) {
      digitalWrite(PIN_LED_RED, HIGH); delay(500);
      portENTER_CRITICAL(&stateLock);
      if (!rule.alarm) digitalWrite(PIN_LED_RED, LOW);   // never switch off a real alarm
      portEXIT_CRITICAL(&stateLock);
      delay(500);
    }
  } else if (cmd == "test") {
    selfTest();
  } else if (cmd == "portal") {
    WifiPortal::startPortal("serial command", true);
  } else if (cmd == "wifi") {
    WifiPortal::printStatus();
  } else if (cmd == "wifi_drop") {           // test: lose the Wi-Fi on purpose, then watch it come back
    Serial.println("WIFI: dropped on purpose. The gas alarm keeps working; reconnecting by itself.");
    WifiPortal::lastTryMs = millis();
    WiFi.disconnect(false, false);
  } else if (cmd == "wifi_reset") {
    WifiPortal::resetConfig();
    mqtt.disconnect();
    WifiPortal::startPortal("wifi reset");
  } else if (cmd.startsWith("mqtt ")) {
    String arg = cmd.substring(5); arg.trim();
    int sp = arg.indexOf(' ');
    if (sp > 0) WifiPortal::setMqtt(arg.substring(0, sp), (uint16_t)arg.substring(sp + 1).toInt());
    else WifiPortal::setMqtt(arg, WifiPortal::active.mqttPort);
  } else if (cmd == "status") {
    Serial.printf("Wi-Fi %s (%s)  MQTT %s  gas V0 %.0f mV  alarm %s  fan %s%s\n",
                  WiFi.status() == WL_CONNECTED ? "ok" : "offline", WiFi.localIP().toString().c_str(),
                  mqtt.connected() ? "ok" : "offline", gasV0Mv, rule.alarm ? "ON" : "off",
                  fan.on ? "on" : "off", fan.locked ? " LOCKED" : "");
    Serial.printf("Chip %.0f C  CPU %lu MHz  mic maths %.0f%% of one core  radio %s  Wi-Fi drops %u\n", temperatureRead(),
                  (unsigned long)getCpuFrequencyMhz(), micLoadPct, WifiPortal::apActive ? "setup network ON (warmer)" : "naps between messages",
                  (unsigned)WifiPortal::discCount);
    WifiPortal::printStatus();
  } else if (cmd.length()) {
    Serial.println("Commands: status | portal | wifi | wifi_drop | wifi_reset | mqtt <ip> [port] | cal | uncal | mic | switch | fan | led | test");
  }
}

// Green LED: steady = all good; blinking = needs attention (warming up, not calibrated,
// sensor unplugged or MQTT offline; the serial monitor says which); off = gas alarm.
void updateGreenLed() {
  portENTER_CRITICAL(&stateLock);
  bool alarm = rule.alarm;
  bool gasOk = !isnan(gasRatio);
  portEXIT_CRITICAL(&stateLock);
  if (alarm) { digitalWrite(PIN_LED_GREEN, LOW); return; }
  bool attention = !gasOk || !mqtt.connected();
  digitalWrite(PIN_LED_GREEN, attention ? ((millis() / 250) % 2) : HIGH);
}

// =============================================================================================
void setup() {
  setCpuFrequencyMhz(CPU_MHZ);     // less heat; before Serial, Wi-Fi and I2S set up their clocks
  Serial.begin(115200);
  delay(200);
  Serial.println("\nVayuMitra ESP32 node, room " ROOM_ID);

  pinMode(PIN_BUZZER, OUTPUT);    digitalWrite(PIN_BUZZER, LOW);
  pinMode(PIN_LED_RED, OUTPUT);   digitalWrite(PIN_LED_RED, LOW);
  pinMode(PIN_LED_GREEN, OUTPUT); digitalWrite(PIN_LED_GREEN, LOW);
  pinMode(PIN_FAN, OUTPUT);       digitalWrite(PIN_FAN, LOW);
  pinMode(PIN_WINDOW, INPUT_PULLUP);
  analogReadResolution(12);

  prefs.begin("vayumitra", false);
  gasV0Mv = prefs.getFloat("v0_mv", 0);
  Serial.printf("GAS: %s. Warming up for %d s; the alarm is armed after that.\n",
                gasV0Mv > 0 ? "calibration loaded" : "NOT calibrated yet (auto-calibrates after warm-up)",
                GAS_WARMUP_S);

  dht.begin();

  // Safety first: highest priority, on core 1. Mic on core 0 at low priority.
  xTaskCreatePinnedToCore(safetyTask, "safety", 4096, nullptr, 5, nullptr, 1);
  xTaskCreatePinnedToCore(micTask, "mic", 6144, nullptr, 1, nullptr, 0);

  WifiPortal::begin(WIFI_SSID, WIFI_PASSWORD, MQTT_HOST, MQTT_PORT, MQTT_USER, MQTT_PASS, []() {
    portENTER_CRITICAL(&stateLock);
    bool a = rule.alarm;
    portEXIT_CRITICAL(&stateLock);
    return a;
  });
  configTime(0, 0, "pool.ntp.org", "time.google.com");     // clock for the "ts" field

  wifiClient.setConnectionTimeout(1000);                   // broker away: wait 1 s, not 3 s, per try
  mqtt.setServer(WifiPortal::mqttHostBuf, WifiPortal::active.mqttPort);
  mqtt.setCallback(onMqttMessage);
  mqtt.setBufferSize(1024);
  mqtt.setSocketTimeout(3);
}

uint32_t lastGasPub = 0, lastTelemetry = 0;
bool autoCalStarted = false;

void loop() {
  WifiPortal::tick();
  if (WifiPortal::consumeMqttChanged()) {
    mqtt.disconnect();
    mqtt.setServer(WifiPortal::mqttHostBuf, WifiPortal::active.mqttPort);
    lastMqttTry = 0;
  }
  keepMqttConnected();
  mqtt.loop();
  handleSerial();

  // First boot: calibrate automatically once the heater has warmed up (retried if rejected).
  if (!autoCalStarted && gasV0Mv <= 0 && !warmingUp()) {
    autoCalStarted = true;
    startCalibration();
  }
  if (nextAutoCalMs && gasV0Mv <= 0 && (int32_t)(millis() - nextAutoCalMs) >= 0) {
    nextAutoCalMs = 0;
    startCalibration();
  }
  finishCalibrationIfDone();

  // Safety state changed? Tell the network (the alarm itself already happened locally).
  bool changed;
  portENTER_CRITICAL(&stateLock);
  changed = safetyChanged;
  safetyChanged = false;
  portEXIT_CRITICAL(&stateLock);
  if (changed) {
    if (rule.alarm) Serial.printf("*** GAS ALARM%s *** buzzer ON %.1f ms after the first sample past the threshold. Fan LOCKED.\n",
                                  alarmSimulated ? " (simulated gas)" : "", latencyMs);
    else Serial.println("Gas alarm cleared (air clean for 30 s). Fan unlocked.");
    publishSafety();
    publishActuators();
  }

  // Fan timer from a "fan on for N minutes" command (refused while locked: retried next loop)
  if (fanOffAtMs && (int32_t)(millis() - fanOffAtMs) >= 0) {
    if (setFan(false, "fan_timer")) { fanOffAtMs = 0; publishActuators(); }
    else fanOffAtMs = millis() + 5000;
  }

  uint32_t now = millis();
  if (now - lastGasPub >= GAS_PUBLISH_MS) { lastGasPub = now; publishGas(); }
  if (now - lastTelemetry >= TELEMETRY_MS) { lastTelemetry = now; publishTelemetry(); publishActuators(); }

  updateGreenLed();
  delay(10);
}
