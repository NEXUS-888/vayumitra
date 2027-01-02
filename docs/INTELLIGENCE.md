# How VayuMitra gets smart

Raw readings → **features** (edge) → **events** (Node-RED rules) → **checked AI decision**.

Each layer adds meaning. "CO₂ = 1,380 ppm" says little. "CO₂ rising 21 ppm/min with the window
shut, so about 4 people are in the room, and the fan has been on for 11 minutes without helping"
is something a person, or an AI, can act on.

> All sensor values in Round 2 are **simulated** by a physics room model (`edge/room_model.py`).
> Scenarios only script *what happens* (people enter, a window opens, gas leaks); the readings
> come from the physics. See [What is simulated](#what-is-simulated).

---

## Layer 1: Raw telemetry

| Sensor | Values | Rate |
|---|---|---|
| SCD40 | CO₂ (ppm), temperature (°C), humidity (%) | 5 s |
| PMS5003 | PM2.5, PM10 (µg/m³) | 5 s |
| INMP441 microphone | noise (dBA), share of time with speech | 5 s summary |
| MQ-2 via ADS1115 | gas Rs/R0 (lower = more gas; clean air ≈ 9.8) | **200 ms** |
| Reed switch | window open / shut | 5 s |

Simulated sensors add the noise and rounding of the real parts (datasheet values) and can be
scripted to fail (`freeze`, `spike`), so fault detection is tested on realistic data.

## Layer 2: Features (`edge/features.py`)

| Feature | Method |
|---|---|
| 1-min / 5-min averages | rolling mean |
| Trend (`*_slope`) | least-squares slope over 5 min (CO₂ ppm/min; temperature and humidity per 10 min) |
| Feels-like (`heat_index_c`) | NOAA Rothfusz regression with NOAA's low/high-humidity adjustments |
| Dew point | Magnus formula, a = 17.62, b = 243.12 °C |
| **People from CO₂** (`occ_co2`) | mass balance: `N = V × (dC/dt + λ(C − C_out)) / 300`, V = 30 m³, λ = air changes per minute (window/fan state), 300 = 0.3 L/min CO₂ per seated adult. Uses a 2-min slope; held steady for 2 min after a window/fan change because the formula assumes steady ventilation |
| People from voice (`occ_voice`) | share of time with speech over 2 min: present ≥ 30%, likely ≥ 5% |
| Unusual value (`*_z`) | z-score against a slowly adapting EWMA baseline |
| Frozen sensor | spread of the last 12 samples below the sensor's noise floor (a live sensor always jitters) |
| Impossible jump | change in 5 s larger than physics allows (CO₂ 300 ppm, temperature 2 °C, humidity 10%) |

## Layer 3: Events (`node-red/lib/rules.js`, `correlate.js`)

Each rule is a table row with **enter** conditions (all must hold), **exit** conditions (any ends
it), **support** signals (confidence = share that agree: low < 0.5 ≤ medium < 0.8 ≤ high),
**evidence** (the numbers the AI will see) and **advice** (fitting and forbidden actions).

Every condition has a plain-English label. The labels travel with the event as `reasons`, so
the UI, the AI and judges see *why* an event started.

| Event | Starts when (all) | Ends when | Why the combination matters | Advice |
|---|---|---|---|---|
| `poor_ventilation` | CO₂ ≥ 1,000 and rising with humidity not falling (or CO₂ ≥ 1,500 at once), temperature not rising, CO₂ sensor healthy | CO₂ < 900 | Breathing raises CO₂ and moisture, not heat | open window / fan |
| `crowding` | ≥ 6 people by CO₂, or ≥ 5 with voices heard | ≤ 3 people | Two independent people estimates | open window / fan |
| `occupancy_mismatch` | camera count and CO₂ estimate differ by ≥ 3 | agree again / photo older than 10 min | Ventilation differs from assumed, or a sensor is off | — |
| `fan_not_helping` | fan on ≥ 10 min, CO₂ ≥ 1,000 and still rising | CO₂ stops rising / fan off | **Closed loop**: it checks its own action and escalates | open window |
| `weak_fan` | an Air Audit measured the fan below 60% of its rated air (CO₂ decay in the empty room) | a later audit finds it at 80%+ | **Discovers what no sensor sees**: a clogged fan. See [AIR_AUDIT.md](AIR_AUDIT.md) | service the fan, open window |
| `heat_discomfort` | feels-like ≥ 30 °C, getting hotter or ≥ 32 °C, CO₂ < 1,000, no cooking | feels-like < 28 °C, or the air became stale (that comes first) | Cause is heat, not stale air | **AC (cool), never fan** |
| `muggy_air` | dew point ≥ 20 °C, temperature < 28 °C, CO₂ < 1,000 | dew point < 18 °C, or the air became stale (that comes first) | A fan only moves damp air | **AC (dry), never fan** |
| `lpg_leak` | edge gas alarm on, and no combustion signs | alarm cleared | Gas without fire | leave room; **no fan switching** |
| `smoke_fire` | gas alarm (or gas falling fast) + PM2.5 rising ≥ 100/min + temperature rising + CO₂ rising | alarm cleared and smoke falling | Combustion: different hazard, different advice | leave room; **no fan switching** |
| `cooking_fumes` | PM2.5 high/rising, gas sensor sees vapours but far above alarm, heat and humidity rising, not fire-fast | PM2.5 < 40 | Normal life: ventilate, no false alarm | fan / open window |
| `outdoor_pollution` | window open, PM2.5 ≥ 60 and rising, CO₂ normal, no cooking vapours | PM2.5 < 50 / window closed | Opposite of stale air | **close window, never open** |
| `stale_and_smog` | CO₂ high **and** very poor air outside (PM2.5 ≥ 60) | either one is over | The two fixes contradict each other, so no fixed answer is right | the AI weighs both forecasts; short break, keep the window shut |
| `noisy_environment` | 5-min noise ≥ 55 dBA for 10 min | < 50 dBA | Comfort issue named in the problem statement | — |
| `sensor_fault` | any sensor frozen or jumped impossibly | 2 min without faults | "Check the sensor", never a false alarm | check sensor; **no ventilation actions** |

Rules for all events:
- **Persistence:** conditions must hold 2 min (default) before an event starts, so short spikes are ignored. Hazards start immediately.
- **Hysteresis:** separate start/end thresholds, so values near a limit don't flicker.
- **The fan runs on a timer, and the timer is renewed while it is needed:** if stale air or cooking fumes are still there a minute before the timer ends, the same order is sent again (`node-red/lib/fantimer.js`, no AI call). Never during a gas alarm.
- **Hazards first:** while a gas hazard is active, comfort events wait (sensor faults still report).
- **Faulty sensors are ignored:** rules that depend on a faulty sensor cannot start for 2 min after its last fault.
- **Smoke vs LPG vs cooking from one gas sensor:** the gas reading alone cannot tell them apart. Fire adds fast-rising smoke, heat and CO₂ and *dries* the air; cooking adds slower particles plus steam, and stays far above the alarm level; LPG adds none of these.
- Messages on `vayumitra/<room>/events` (one engine per room, `lib/rooms.js`): `{id, type, state: started|updated|ended, ts, severity, confidence, evidence, summary, reasons, advice}`. `updated` is sent when severity changes (CO₂ passes 1,500 ppm; it drops back only below 1,400, so it cannot flap).

### Proof

`tests/js/scenarios.test.js` plays the real simulator output of all 13 scenarios
(`tests/js/fixtures/`, made by `python -m edge.export_streams`) through the rule engine and checks
that each produces its expected events and nothing unexpected.

## Layer 3b: The building (`node-red/lib/building.js`)

Every room has its own device, rules, AI and checks. A second, small correlator reads the event
messages of **all** rooms and looks for what no single room can see:

| Building event | When | What it does |
|---|---|---|
| `building_gas_alert` | an LPG leak or smoke/fire event in any room | Tells every room where the danger is (*"Gas leak in Kitchen: do not switch anything on or off in any room… call 1906"*). While it lasts, **no fan is switched in any room**: the AI policy refuses fan commands everywhere (`policy.js`, `buildingHold`), and the AI context tells the model why. LPG drifts next door, and switching electrics can spark. |
| `shared_outdoor_pollution` | `outdoor_pollution` in 2+ rooms at once | The dust is coming from outside, not from any one room: close windows in every room. |
| `shared_poor_ventilation` | `poor_ventilation` in 2+ rooms at once | Check the building's fresh-air supply before blaming each room. |
| `shared_heat_discomfort`, `shared_muggy_air` | the same comfort problem in 2+ rooms | A building-wide cause (sun load, humid weather), building-wide advice. |

**Silent rooms:** a watchdog (every 10 s) marks a room offline after 2 minutes without messages. Its comfort
events end; a gas or smoke alert stays, with the note that the device stopped reporting.

Building events use the same `started / updated / ended` lifecycle on `vayumitra/building/events`;
a retained `vayumitra/building/active` lists what is active now, for pages opened later.

**Proof:** `tests/js/building.test.js` (incl. two rooms replaying the real `outdoor_pollution` stream
at the same time, and the real `lpg_leak` stream), `tests/js/pipeline.test.js` (fan held during a
building alert, advice still allowed), and the building KPI: `python -m edge.record_building` scores
every act of the 3-room demo building ([KPI_METHOD.md](KPI_METHOD.md#building-kpi)).

## Thresholds and sources

| Value | Used for | Source |
|---|---|---|
| CO₂ 1,000 ppm (clear 900) | stale air | Widely used indoor guideline derived from ASHRAE 62.1 (≈ 700 ppm above outdoor) |
| 0.3 L/min CO₂ per seated adult | occupancy, room model | ASHRAE; Persily & de Jonge (2017), *Indoor Air* 27(5) |
| Heat index (NOAA Rothfusz) | feels-like | NOAA/NWS Weather Prediction Center heat index equation |
| Feels-like 30 °C (clear 28) | heat discomfort | NOAA "caution" band (27–32 °C) |
| Dew point 20 °C (clear 18) | muggy air | NWS dew-point comfort scale: ≥ 20 °C feels oppressive to most people |
| PM2.5 60 µg/m³ | outdoor pollution, chart line | India NAAQS 24-hour limit (CPCB, 2009) |
| Noise 55 dBA | noisy room | WHO Guidelines for Community Noise (1999), serious-annoyance level |
| MQ-2 alarm Rs/R0 0.8 (≈ 900 ppm LPG) | gas alarm | MQ-2 datasheet LPG curve; ≈ 5% of LPG's lower explosive limit (~1.8–2.1%) |
| MQ-2 clear Rs/R0 1.2 (≈ 380 ppm) | alarm hysteresis | MQ-2 datasheet LPG curve |
| Rs/R0 below 8.5 = vapours present | cooking vs outdoor smog | between clean air (9.8) and alarm (0.8), from the scenarios' simulated readings |
| PM2.5 rising ≥ 100 µg/m³/min | fire vs cooking | Simulated: fire raises PM ~10× faster than frying |

## What is simulated

The room model (`edge/room_model.py`) uses first-order physics: CO₂ and moisture from people,
heat balance with walls and ventilation, particle deposition, LPG and smoke accumulation, and
log-summed noise. Air changes per hour: 0.5 closed, 4 with a window, +4 with the exhaust fan.
The MQ-2 response uses two points read off each datasheet curve (LPG: 200 ppm → 1.62,
10,000 ppm → 0.26; smoke: 200 ppm → 3.4, 10,000 ppm → 0.6). For the finale the same code runs
on real sensors through the `SensorSource` interface (`edge/sensors.py`, `docs/HARDWARE.md`).
