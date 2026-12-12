# Hardware plan for the finale

Round 2 runs on **simulated sensors** (`edge/sensors.py: SimulatedSensors`). For the offline finale
(January 2027, CIT campus) the same edge code runs on a Raspberry Pi with real sensors, by swapping
in `RealSensors` (same `SensorSource` interface). Nothing above the sensor layer changes.

## Parts

| Part | Measures | Interface | Notes |
|---|---|---|---|
| Raspberry Pi 4 / 5 | edge computer | — | runs `edge/` (safety rule, features, camera blur) |
| Sensirion **SCD40** | CO₂ (photoacoustic NDIR), temperature, humidity | I²C, addr 0x62 | 5 s readings |
| Plantower **PMS5003** | PM1, PM2.5, PM10 | UART 9600 baud | team already owns one |
| **MQ-2** + **ADS1115** | LPG / smoke (Rs/R0) | analog → I²C ADC, addr 0x48 | 24–48 h burn-in, R0 calibrated in clean air |
| **INMP441** | noise (dBA), speech-band share | I²S | team already owns one; no audio is stored or sent |
| Pi Camera (v2 / v3) | snapshots on request | CSI | faces blurred on the Pi before saving |
| Active buzzer + red LED | local alarm | GPIO via transistor | |
| 5 V relay module (opto-isolated) | exhaust fan | GPIO | relay is **frozen** during a gas alarm |
| Reed switch | window open / shut | GPIO, pull-up | |

Estimated cost (from our Round 1 proposal): about **₹3,100–5,100** plus the PMS5003 and INMP441 we
already have.

## Pin map (Raspberry Pi 40-pin header)

| Signal | Pi pin (GPIO) |
|---|---|
| I²C SDA (SCD40, ADS1115) | pin 3 (GPIO2) |
| I²C SCL | pin 5 (GPIO3) |
| PMS5003 TX → Pi RX | pin 10 (GPIO15) |
| PMS5003 RX ← Pi TX | pin 8 (GPIO14) |
| INMP441 SCK | pin 12 (GPIO18) |
| INMP441 WS | pin 35 (GPIO19) |
| INMP441 SD | pin 38 (GPIO20) |
| Buzzer (via NPN transistor) | pin 11 (GPIO17) |
| Alarm LED (330 Ω) | pin 13 (GPIO27) |
| Fan relay IN | pin 15 (GPIO22) |
| Window reed switch | pin 16 (GPIO23) |
| 5 V (PMS5003, MQ-2 heater, relay) | pins 2 / 4 |
| 3.3 V (SCD40, ADS1115, INMP441) | pins 1 / 17 |

**MQ-2 output** goes through a 10 kΩ / 20 kΩ divider into ADS1115 A0, so the ADC never sees more than
3.3 V. Rs is computed from the divider voltage and the module's load resistor; R0 is measured once in
clean air (datasheet: Rs/R0 ≈ 9.8 in clean air).

## Software for the finale

- `RealSensors.read_telemetry()`: SCD40 via Sensirion's I²C driver, PMS5003 frame parser, INMP441
  1 s Leq (A-weighted) and 300–3400 Hz energy share, reed switch state.
- `RealSensors.read_gas()`: ADS1115 single-shot read at 5 Hz.
- `actuators.py`: GPIO outputs (same `set_fan` gate, so the lock still applies).
- `camera.py`: `picamera2` frame instead of a stock photo; same detect → blur → re-check → save path.
  With a real camera, `source` becomes `camera`, and the people count feeds the occupancy rule.

## Safety notes for the demo

- Test gas: a butane lighter released briefly near the MQ-2 (never an open flame), in a ventilated
  room, with a supervisor present.
- The fan relay only switches a low-voltage DC fan in the demo.
