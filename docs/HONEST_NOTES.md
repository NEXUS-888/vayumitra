# What is simulated, what is real, and what we know is imperfect

| Simulated (Round 2) | Real |
|---|---|
| **Sensor readings**, from a physics room model (`edge/room_model.py`) with datasheet noise and scripted faults | All software: edge safety rule, features, correlation, AI pipeline, checks, Promise Ledger, UI, MING stack |
| Camera: public-domain stock photos (credits in `assets/photos/CREDITS.md`) | Face blurring and its verification |
| Fan, buzzer and LED (state only) | **Gemini answers**: real API calls, recorded and replayed |

The code reads sensors through a `SensorSource` interface. For the finale, an **ESP32** sensor node
reads real sensors (DHT11, INMP441 microphone, MQ-2 gas, window switch) and runs the gas alarm and
fan lock on the board itself; a **Raspberry Pi 4** hub runs the same MING stack and AI over Wi-Fi MQTT,
with the same topics.

**The ESP32 node is already built and gas-tested** (19 December 2026). Butane from an unlit lighter at the
MQ-2 switched on the buzzer and red LED 200 ms after the reading crossed the threshold (from the board's serial
log), and the alarm cleared itself after 30 s of clean air. The demo video shows the test.
Since 27 December the board also feeds the full stack over Wi-Fi: its real readings go through the same rules, and
the fan command that comes back switches the real fan (`edge/run_esp32.py`, `docker-compose.esp32.yml`).
Firmware: [`firmware/esp32/`](../firmware/esp32/); its gas rule and voice detector are unit-tested in CI.

| Our node (green LED = alarm armed) | Gas test: red alarm LED on |
|---|---|
| ![Our hand-wired ESP32 node](../results/screenshots/hardware_board.png) | ![Gas test with an unlit lighter](../results/screenshots/hardware_gas_alarm.png) |

<p align="center">
  <img src="../results/screenshots/hw_gas_test.gif" width="280" alt="Real ESP32 node reacting to butane from an unlit lighter at the MQ-2 sensor — red alarm LED turns on locally in 200 ms"><br>
  <em>Unlit-lighter butane test on the real ESP32 node: local MQ-2 gas alarm latches in ~200 ms (no cloud, no AI in the loop).</em>
</p>

CO₂ and PM2.5 stay simulated and labelled, because real sensors
for them cost ₹1,500+ each and our parts budget is ₹500. Parts and pin map:
[docs/HARDWARE.md](HARDWARE.md) · wiring and flashing: [docs/WIRING.md](WIRING.md).
Because the room model and the forecaster share physics, Promise Ledger accuracy here is an upper
bound; with real sensors the gaps (and diagnoses) will be larger. One scenario (`clogged_fan`) breaks
that symmetry on purpose: it hides a weak fan inside the physics, and VayuMitra has to discover it.

## Honest notes

- **The checks verify numbers and actions, not every word.** Two real recorded answers (`recorded/clogged_fan.json`)
  show the limit. Gemini wrote "Last promise was broken" when the ledger said the advice was *not followed*
  (the window stayed shut). It also wrote "opening the window will bring CO2 down to 1090 ppm" when CO2 was
  1086 ppm: 1,090 is the real forecast (the rise slows from 1,370 to 1,090), but "down" is wrong. Every number
  was grounded, so both answers passed. Prompt rules 2 and 6 now cover these cases; the recorded answers stay
  exactly as Gemini wrote them, because we never edit recorded AI output.
- **Prompt size:** Round 1 estimated ~300 tokens, which was the context alone. Real calls also carry the fixed
  rules and the answer format: a median 1,108 input tokens (1,084 text-only, 2,197 with a photo), measured.
- **Building recording:** 1 of its 40 AI decisions came from the rule-based fallback, because the replay had no
  recorded Gemini answer for that moment (a noise event in the clogged-fan room). It still passed all three checks.
- **Snapshots:** the web-demo photos were re-blurred on 2026-12-19 with the improved two-detector blur. Face
  counts inside the recorded messages (for example "5 faces blurred") come from the earlier detector.

## Roadmap to the finale (January 2027)

- Live demo on real hardware: ESP32 sensor node + Raspberry Pi 4 hub ([docs/HARDWARE.md](HARDWARE.md)); a phone camera's people count feeds the occupancy rule.
- Kannada and Hindi answers (the language field already exists in the context).
- 20 scenarios with human 1–5 relevance ratings.
- Promises for AC and window-closing advice (needs an outdoor sensor and a thermal model).
- More ESP32 nodes = more rooms (the software already runs many rooms; each device only needs its own `ROOM_ID`).

## References

Thresholds and sources are listed in [docs/INTELLIGENCE.md](INTELLIGENCE.md#thresholds-and-sources):
ASHRAE 62.1 practice for CO₂; Persily & de Jonge (2017) for CO₂ generation; NOAA heat index;
Magnus dew point; India NAAQS (CPCB) for PM2.5; WHO community noise guidelines; Winsen/Hanwei MQ-2
datasheet; India LPG emergency helpline 1906 (PMUY). Full reference list in our Round 1 proposal.
