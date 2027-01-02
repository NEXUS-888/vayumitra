# Hardware plan for the finale

Round 2 runs on **simulated sensors** (`edge/sensors.py: SimulatedSensors`). For the offline finale
(January 2027, CIT campus) we build a real, low-cost setup on a **₹500 budget**:

- an **ESP32** in the room reads the sensors, runs the **gas safety rule locally**, and drives the
  buzzer, LEDs and fan;
- the **Raspberry Pi 4** (provided by the organisers) is the hub: Mosquitto, Node-RED, InfluxDB,
  Grafana, the feature code and the AI. The ESP32 talks to it over Wi-Fi (MQTT, same topics as now).

```
 ESP32 (sensor node)                          Raspberry Pi 4 (hub)
 DHT11, INMP441, MQ-2  --Wi-Fi / MQTT-->      Mosquitto, Node-RED, InfluxDB,
 buzzer, LEDs, fan  <-- gas safety rule        Grafana, features, AI,
                        runs on the ESP32      simulated CO2 / PM2.5
```

**Why the safety rule sits on the ESP32:** the gas sensor, buzzer and fan are all wired to the same
board, so the alarm fires in under a second even if Wi-Fi, the Pi or the AI is down. The fan lock is
enforced there too: the ESP32 ignores fan commands while a gas alarm is active.

**What stays simulated (and is labelled "simulated" on screen):** CO₂ and PM2.5. Real sensors for
these (SCD40 / MH-Z19C, PMS5003) cost ₹1,500+ each, which is over budget. The Pi mixes these two
simulated signals with the real readings so every rule still runs.

## Parts

| Part | Qty | What it does | Status / approx. ₹ |
|---|---|---|---|
| Raspberry Pi 4 Model B | 1 | Hub: broker, dashboard, rules, AI | provided |
| ESP32 WROOM dev board | 1 | Sensor node + local gas alarm | owned |
| DHT11 | 1 | Temperature and humidity (1 °C steps, ±2 °C) | owned |
| Phone with "IP Webcam" app | 1 | Camera: people count, faces blurred on the Pi | owned |
| Jumper wires, resistors, 1N4007 diodes | – | Wiring; diode protects the fan transistor | owned |
| Slide switch (SPDT) | 1 | "Window open / shut" (middle leg → GPIO13, one outer leg → GND) | owned |
| 100 nF ceramic capacitor ("104") | 1 | Smooths supply noise near the MQ-2 | owned |
| **INMP441** I²S microphone | 1 | Noise level and "people talking" share; no audio stored or sent | 200–250 |
| **MQ-2** gas module | 1 | LPG / smoke. Needs 24–48 h powered burn-in | 90–120 |
| 5 V mini DC fan | 1 | Exhaust fan (on for stale air, locked in a gas alarm) | 40–60 |
| Active buzzer, 5 V | 1 | Gas alarm | owned |
| 2N2222 transistor | 2 | Switches the fan (1 spare) | 10 |
| BC547 transistor | 2 | Switches the buzzer (1 spare) | 7 |
| Red + green LED | 2 each | Alarm / system OK | 10 |
| 100 nF ceramic capacitor | 1 | Second one, near the mic | 2 |
| Small breadboard (400-point, half size) | 1 | Holds the parts; the ESP32 stays off the board and connects with female-to-male wires (~25 F-M, ~10 M-M) | 50–70 |

Total to buy: about **₹410–550**. To stay under ₹500, skip the spare transistors. Prices are rough
Indian retail estimates; local shops are often cheaper than online + shipping.
INMP441 boards usually come with the header pins **not soldered**; ask the lab to solder them.

Ask the organisers: does the Pi come with a 5 V 3 A USB-C power supply and a microSD card, and how much
RAM does it have (decides whether the Docker stack runs on the Pi or a laptop)?

## ESP32 pin map

| Part | ESP32 pin | Notes |
|---|---|---|
| MQ-2 VCC / GND | 5V (VIN) / GND | heater needs 5 V |
| MQ-2 AO | via 10 kΩ / 20 kΩ divider → **GPIO34** | divider keeps the input ≤ 3.3 V; GPIO34 is ADC1, which works while Wi-Fi is on. 20 kΩ = two 10 kΩ in series |
| DHT11 data | **GPIO4** | 3.3 V power; 10 kΩ pull-up if it is a bare sensor (modules have one) |
| INMP441 SCK / WS / SD | **GPIO26 / GPIO25 / GPIO33** | VDD 3.3 V, L/R → GND |
| Buzzer | **GPIO27** → 1 kΩ → BC547 base | buzzer between 5 V and the collector, emitter to GND |
| Red LED / green LED | **GPIO18 / GPIO19** | each through 330 Ω to GND |
| Fan | **GPIO23** → 330 Ω → 2N2222A base | fan between 5 V and the collector; 1N4007 across the fan (stripe to 5 V) |
| "Window" switch | **GPIO13** ↔ GND | internal pull-up; LOW = window open |

Power the ESP32 from a phone charger (1 A or more), not a laptop port: the MQ-2 heater, fan and Wi-Fi
together draw about 0.6 A.

**Heat:** the firmware runs the chip at 80 MHz, lets the Wi-Fi radio nap between messages and switches
the setup network off once connected (`status` shows the chip temperature). The MQ-2 has a heater
inside, so it is always hot to the touch. That is normal.

**MQ-2 reading:** Rs is computed from the divider voltage and the module's load resistor; R0 is
measured once in clean air after burn-in (datasheet: Rs/R0 ≈ 9.8 in clean air). Same thresholds,
persistence and hysteresis as `edge/safety.py`.

## Software for the finale

- **Done:** `firmware/esp32/` (Arduino): reads DHT11, INMP441 (sound level + speech-band share) and
  MQ-2 (every 200 ms); runs the gas rule and fan lock locally (`gas_rule.h`, tested on a PC by
  `tests/firmware/test_gas_rule.cpp`); publishes `gas`, `safety`, `actuators` and raw `esp32`
  readings; obeys `cmd/fan` only when not locked. Wiring and flashing: `docs/WIRING.md`.
- **Done:** hub side (`edge/run_esp32.py`): takes the ESP32's readings, adds simulated CO₂ and PM2.5
  (listed in a `simulated` field and labelled on screen) and publishes the normal telemetry and
  features. The simulated CO₂ reacts to the real window switch and the real fan. The gas alarm stays
  on the ESP32. Start it with `docker-compose.esp32.yml`, which also opens MQTT to the hotspot
  network. Tested end to end with a laptop as the hub (27 December 2026); not yet run on a Pi 4
  (checklist: [PI_HUB.md](PI_HUB.md)).
- **To do:** `camera.py`: grabs a frame from the phone's IP Webcam URL instead of a stock photo; same
  detect → blur → re-check → save path.

## Safety notes for the demo

- Test gas: a butane lighter released briefly near the MQ-2 (never an open flame), in a ventilated
  room, with a supervisor present.
- Everything runs on 5 V; nothing is connected to mains power.
