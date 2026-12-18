// VayuMitra ESP32 node: pins and settings in one place.
// Wiring guide: docs/WIRING.md. Gas thresholds live in gas_rule.h (same as edge/config.py).
#pragma once

// ---- Room ----
#define ROOM_ID "room1"              // goes into every MQTT topic: vayumitra/room1/...

// ---- Pins (ESP32 DevKit, WROOM-32) ----
#define PIN_GAS_ADC   34             // MQ-2 AO through the 10k/20k divider (ADC1: works with Wi-Fi on)
#define PIN_DHT       4              // DHT11 data
#define PIN_MIC_SCK   26             // INMP441 SCK (bit clock)
#define PIN_MIC_WS    25             // INMP441 WS  (word select)
#define PIN_MIC_SD    33             // INMP441 SD  (data out of the mic)
#define PIN_BUZZER    27             // BC547 base (through 1k): active buzzer
#define PIN_LED_RED   18             // alarm LED (through 330 ohm)
#define PIN_LED_GREEN 19             // status LED (through 330 ohm)
#define PIN_FAN       23             // 2N2222 base (through 1k): 5 V mini fan
#define PIN_WINDOW    13             // slide switch middle leg; outer leg to GND
#define WINDOW_OPEN_WHEN_LOW true    // switch closed (pin pulled to GND) = window open

// ---- MQ-2 gas sensor ----
#define GAS_DIVIDER_TOP_OHM    10000.0f   // AO -> 10k -> GPIO34
#define GAS_DIVIDER_BOTTOM_OHM 20000.0f   // GPIO34 -> 20k (two 10k in series) -> GND
#define GAS_SUPPLY_MV          5000.0f    // MQ-2 module powered from 5 V
#define GAS_WARMUP_S           120        // heater warm-up after power-on: alarm not armed yet
#define GAS_CAL_SAMPLES        50         // clean-air calibration: 50 x 200 ms = 10 s
#define GAS_PERIOD_MS          200        // the safety rule sees every sample (5 per second)

// ---- Timing ----
#define GAS_PUBLISH_MS         1000       // 1 gas message per second to MQTT
#define TELEMETRY_MS           5000       // DHT11 + mic summary + window every 5 s

// ---- INMP441 microphone ----
#define MIC_RATE_HZ        16000
#define MIC_FRAME_SAMPLES  512            // 32 ms frames
#define MIC_DBFS_TO_DB     120.0f         // INMP441: -26 dBFS at 94 dB SPL
#define MIC_CAL_DB         0.0f           // add/subtract after comparing with a phone sound-meter app
#define VOICE_MIN_DB       50.0f          // a frame this loud...
#define VOICE_BAND_SHARE   0.55f          // ...with this share of energy in 300-3400 Hz counts as speech

// ---- Safety messages (same text as edge/config.py) ----
#define LPG_HELPLINE "1906"
static const char* SAFETY_STEPS[] = {
  "Close the gas cylinder regulator.",
  "Do not touch any electrical switch (a spark can ignite gas).",
  "Leave the room and keep the door open.",
  "Call the LPG emergency helpline 1906.",
};
