# VayuMitra · वायुमित्र · "air friend"

**A GenAI indoor climate and building-safety copilot that checks its own work.**

> Fixed rules only where lives are at stake. The AI decides the rest, and every answer is checked.
> **And every action is a promise: VayuMitra keeps its promises, and tells you when it can't.**

![tests](https://github.com/NEXUS-888/vayumitra/actions/workflows/tests.yml/badge.svg)
![stack](https://img.shields.io/badge/stack-MQTT%20%C2%B7%20Node--RED%20%C2%B7%20InfluxDB%20%C2%B7%20Grafana-1f6f6a)
![ai](https://img.shields.io/badge/GenAI-Gemini%20Flash%20(free%20tier)-1f6f6a)
![data](https://img.shields.io/badge/sensors-simulated%20(physics%20model)-b7791f)

SIC Hackathon 2026 · Problem 2 (GenAI-Powered Multimodal Indoor Ambient Climate & Building Safety
Copilot) · Team **Node Ninjas**: Ankitha Jade, Sindhu G V, Vishal Gowda B

**Try it now, nothing to install:** [**web demo**](https://nexus-888.github.io/vayumitra/), a recording of the
real stack playing through the real pages · **Run it yourself:** one command ([Quick start](#quick-start)), or hand
[SETUP_WITH_AI.md](SETUP_WITH_AI.md) to your AI coding agent

**Live web demo:** [**nexus-888.github.io/vayumitra**](https://nexus-888.github.io/vayumitra/) · **Screenshots:** [results/screenshots/](results/screenshots/) ·
**KPI report:** [results/KPI_REPORT.md](results/KPI_REPORT.md) · **Every real AI prompt and answer:** [recorded/](recorded/) ·
**Demo video source (Remotion):** [video/](video/)

![Building overview: three rooms, worst first, with a building-wide alert](results/screenshots/building_gas_alert.png)

![Copilot for one room](results/screenshots/copilot.png)

---

## What's different

| # | Idea | In one line | Proof |
|---|---|---|---|
| ★ | **Promise Ledger** | Physics forecasts every option; the AI may only quote those numbers; every action becomes a promise checked 10 min later; a broken promise is turned into a diagnosis ("as if 3 more people than counted") | [docs/PROMISE_LEDGER.md](docs/PROMISE_LEDGER.md), `node-red/lib/forecast.js`, `ledger.js`, KPI report |
| ★ | **Air Audit** | When the room empties, the CO₂ people left behind fades at the rate fresh air comes in: a free airflow meter (tracer-gas decay, ASTM E741). It measured a fan secretly set to 35% at 33%, said "service the fan", and recalibrated its own forecasts | [docs/AIR_AUDIT.md](docs/AIR_AUDIT.md), `edge/air_audit.py`, `scenarios/clogged_fan.yaml`, KPI report |
| ★ | **The building, not just a room** | Every room has its own device, rules and AI; a building layer looks *across* rooms. A gas leak in the kitchen warns every room and holds **every** fan in the building; dust rising in several rooms at once is recognised as city smog ("close windows everywhere"). Add a room = start one more device with a new `ROOM_ID` | `node-red/lib/building.js`, `tests/js/building.test.js`, building KPI, [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) |
| 1 | **A safety path the AI can never touch** | The gas alarm fires on the edge in ~200 ms, works with the network down, and **locks the fan** (switching electrics in an LPG leak can spark) | `tests/python/test_safety.py`, 20 timed trials in the KPI report |
| 2 | **Physics room simulator** | Scenarios script *what happens* (people enter, gas leaks); a physics model produces the readings. No scenario or KPI uses typed-in sensor values | `edge/room_model.py`, `scenarios/*.yaml` |
| 3 | **Correlation, not single thresholds** | Smoke vs LPG vs cooking from one gas sensor + particles + heat + humidity; stale air vs outdoor smog need *opposite* window advice | `node-red/lib/rules.js`, `tests/js/scenarios.test.js` |
| 4 | **People from three sources** | CO₂ mass balance, voice activity, camera | `edge/features.py`, rule `occupancy_mismatch` |
| 5 | **Closed loop** | After switching the fan on it checks CO₂ really falls; if not, it escalates | rule `fan_not_helping`, Promise Ledger |
| 6 | **Verified AI with traceable numbers** | Every Gemini answer passes schema, grounding and action-policy checks; in the UI every number is underlined with its source; a 24-case red team is 100% blocked | `node-red/lib/validate.js`, `policy.js`, `tests/js/adversarial.test.js` |
| 7 | **Privacy-first camera** | No video. One photo only when needed; faces blurred on the device and re-checked before anything leaves | `edge/camera.py`, `tests/python/test_camera_privacy.py` |

Plus full transparency: every prompt sent to Gemini and every answer is saved in [`recorded/`](recorded/).

## Results

<!-- KPI:START -->
*Copied automatically from [results/KPI_REPORT.md](results/KPI_REPORT.md) by `python -m edge.kpi`.*

### Official KPIs

| KPI | Result | Target |
|---|---|---|
| **Edge Anomaly Response** (gas alarm latency, wall clock) | median **200.0 ms**, max 200.7 ms over 20/20 trials; broker down: 5/5 fired, max 200.7 ms; fan switched during alarm: 0 | < 1,000 ms, works offline |
| **Structured Output Integrity** | 100.0% of 31 decisions valid after checks; real AI answers first-try pass 87.1%, grounded 100.0%; fallbacks 0; unsafe fan commands sent: **0**; red-team blocked **24/24** | 100% valid, ≥ 95% grounded, 0 unsafe, 100% red-team |
| **GenAI Contextual Relevance** | **11/11** scenarios (100.0%): right cause named + right actions + right status | ≥ 90% |

### Bonus KPIs

| KPI | Result |
|---|---|
| Event correlation accuracy | 11/11 scenarios fully correct; recall 100.0%, precision 100.0%; gas alarm correct in 11/11 |
| **Promise Ledger** (forecast accuracy) | 9 promises resolved: 2 kept, 1 broken (diagnosed), 6 advice not followed; accuracy 66.7%, mean error 79 ppm |
| Privacy | 0 faces detectable in 19 blurred snapshots (re-scanned with YuNet + Haar detectors); raw images published: 0 |
| Data reduction | ~587,520 raw readings/day → ~79.2 event-driven AI calls/day; median prompt 1,108 tokens (1,084 text-only, 2,197 with a photo) |
| AI latency (real Gemini, recorded) | median 1,890 ms, max 12,703 ms over 31 answers |
| **Air Audit** (hidden fault found from CO2 decay alone) | clogged_fan: fan secretly at **35%**, measured **33%** (error 2 points) at sim minute 23.8; weak_fan event: minute 23.8; false weak-fan alarms in other scenarios: 0 |
| Closed loop | fan_not_helping detected in crowded_meeting: yes |
| **Building correlation** (3 rooms, `python -m edge.record_building`) | **5/5** acts: right building alerts and shared causes, nothing extra; fan commands sent during a building gas alert: **0**; building alert 5 ms after the edge alarm; AI decisions in all rooms passing all 3 checks: 40/40 (1 of them from the rule-based fallback) |
| **Scale** (load test, `tools/load_test.py`) | 250 rooms at 20x = the message rate of **5,000 real rooms** on one Node-RED: event delay median 84.7 ms, p95 138.3 ms; Node-RED CPU avg 30.7% (`results/LOAD_TEST.md`) |
| Unit tests | Python: 97 passed in 28.97s; JavaScript: 146 passed, 0 failed |

<!-- KPI:END -->

## Architecture

```mermaid
flowchart LR
  subgraph EDGE["Edge device, one per room (Python · simulates a Raspberry Pi · demo: Classroom, Kitchen, Office)"]
    RM[Physics room model] --> SENS[Simulated sensors<br/>SCD40 · PMS5003 · MQ-2 · INMP441 · reed switch]
    SENS --> SAFE[Gas safety rule<br/>alarm ~200 ms · fan locked]
    SENS --> FEAT[Feature engine<br/>trends · feels-like · people from CO₂<br/>Air Audit: real fan from CO₂ decay]
    CAM[Camera<br/>faces blurred on device]
  end
  subgraph STACK["Docker · MING stack"]
    MQ[(Mosquitto<br/>private broker)]
    NR[Node-RED<br/>per-room correlation · AI · 3 checks · Promise Ledger<br/>building layer: alerts across rooms]
    TG[Telegraf] --> IDB[(InfluxDB)] --> GF[Grafana]
  end
  GEM[[Gemini Flash]]
  UI[Copilot web UI]
  SENS -- telemetry --> MQ
  FEAT -- features --> MQ
  SAFE -- alarm --> MQ
  MQ <--> NR
  NR <--> GEM
  CAM -- blurred photo --> NR
  MQ --> TG
  MQ <--> UI
  NR -- approved fan command --> MQ
```

Each room's edge device reads its sensors, runs the gas rule locally and computes features. Every
topic carries the room (`vayumitra/<room>/...`). Node-RED keeps separate state per room, turns features
into events (`rules.js`), asks Gemini only when something changes, checks every answer, sends approved
fan commands back to that room's device, and records each action as a promise. A building layer
(`building.js`) reads every room's events and raises alerts across rooms. Telegraf copies every MQTT
message into InfluxDB for Grafana (one dashboard, pick the room). The Copilot pages talk MQTT over WebSockets.

## How it gets smart

1. **Raw readings** every 5 s (gas every 200 ms).
2. **Features** on the edge: 5-min trends, NOAA heat index, dew point, **people estimated from the CO₂
   mass balance**, voice activity, unusual-value scores, frozen/jumping sensor detection.
3. **Events** in Node-RED: 13 readable rules with persistence, hysteresis and confidence. Each rule
   lists its conditions in plain English, and those reasons travel with the event.
4. **AI decision**: a small JSON context (~350 tokens) + fixed rules + a blurred photo → Gemini →
   three checks → action + **promise** (physics forecast) → checked 10 minutes later.
5. **Building**: events from every room → building alerts (gas anywhere holds every fan) and shared
   causes (the same problem in 2+ rooms points outside the room).

Details and every threshold with its source: [docs/INTELLIGENCE.md](docs/INTELLIGENCE.md) ·
AI pipeline: [docs/AI_PIPELINE.md](docs/AI_PIPELINE.md) · Example real answers: [KPI report](results/KPI_REPORT.md#example-real-ai-answers)

## Safety design

The gas rule runs in the edge loop that reads the sensor. It switches the buzzer, LED and fan lock
**before** it tries to tell anyone, and the MQTT message is fire-and-forget. During a leak the fan
relay is **frozen in its current state**, because switching it can spark. Neither the AI nor any rule
can silence the alarm or unlock the fan; the edge itself refuses fan commands while locked.
→ [docs/SAFETY.md](docs/SAFETY.md)

## Privacy

No video stream and no audio recording. A photo is taken only when an event that benefits from it
starts, or when someone asks a question. Faces are found on the edge by two detectors (YuNet, a
230 KB neural net that also catches small and turned-away faces, plus OpenCV's Haar detectors) and
blurred. The edge then re-checks the exact JPEG it is about to save and blurs anything that still looks
like a face; if it cannot get a clean result, it blurs the whole photo. Only the blurred 640 px copy is
saved, and Gemini receives only that copy. The privacy KPI re-scans every published snapshot with both
detectors. The microphone reports only a noise level and a "speech share".

## Built to deploy, built to scale

- **One device per room, one small server per building.** Adding a room = starting one more device with
  a new `ROOM_ID`; Node-RED, Grafana and the building page pick it up with no code changes.
- **Measured load:** one laptop-sized stack carried the message rate of **5,000 rooms** (250 rooms at
  20×) with a median event delay of 85 ms, and every AI decision still passed all three checks
  ([docs/SCALING.md](docs/SCALING.md)).
- **Locked-down broker for real buildings:** logins, per-room access rules (a kitchen device cannot fake
  the classroom's readings or gas alarm) and TLS, checked by `tools/check_mqtt_acl.py` (10/10)
  ([docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)).
- **Works without the internet:** alarms, events, building alerts and rule-based advice keep running;
  only new AI answers pause. The pages carry their own copy of `mqtt.js`.

## Quick start

**No install:** open the [web demo](https://nexus-888.github.io/vayumitra/). It plays a recording of the real
stack (one loop of the 3-room building) through the real Copilot pages; jump between acts at the bottom.

**With an AI coding agent:** paste *"Clone https://github.com/NEXUS-888/vayumitra and set it up by following
SETUP_WITH_AI.md"* into Claude Code, Cursor, Copilot or Gemini CLI. The steps are in [SETUP_WITH_AI.md](SETUP_WITH_AI.md).

The full stack requires Docker Desktop.

**One click:** on Windows, double-click `start.bat` (stop with `stop.bat`). On macOS or Linux, run `./start.sh`.
It starts Docker if needed, creates `.env` on the first run, starts the whole stack, and opens the Copilot website
(Grafana is at http://localhost:3000). If Windows says a port is "forbidden by its access permissions", run `fix_ports_windows.bat` once.

**Install it as an app:** the Copilot website is an installable web app (PWA). Click **Install app** in its
header (or the install icon in Chrome/Edge's address bar) to get a desktop or home-screen icon that
opens full-screen. Browsers allow installing over plain `http://` only on `localhost`; installing on a
phone over Wi-Fi would need HTTPS (roadmap). A phone-sized browser window shows the mobile layout.

**Or by hand:**

```bash
git clone https://github.com/NEXUS-888/vayumitra.git && cd vayumitra
cp .env.example .env          # works as-is in replay mode; add a Gemini key for live mode
docker compose up -d
```

Then open:
- **Building overview:** http://localhost:1880/copilot/ (click a room for its copilot)
- **Grafana:** http://localhost:3000 (no login; pick the room at the top)
- **Node-RED flow:** http://localhost:1880

Three edge containers (Classroom, Kitchen, Office) play [`buildings/demo.yaml`](buildings/demo.yaml) in sync at
20× speed, about 10 minutes per loop: a busy morning, a gas leak in the kitchen, a smog day, a pan fire,
and a quiet evening when the classroom fan gets audited. All 11 scenarios appear. **Replay mode** (default)
answers with the real Gemini responses recorded in `recorded/`, so no API key is needed.

**Test Lab (inject anything, no hardware):**

```bash
docker compose -f docker-compose.yml -f docker-compose.lab.yml up -d --build
```

Open http://localhost:1880/copilot/lab.html. Play any of 21 situations with one click (the 11 scenarios, 5 extra
ones such as a sensor glitch, 5 for the whole building), or set values yourself: people, window, fire, gas leak,
outside weather, broken sensors, or a forced reading. The page lists what *should* happen and ticks it when it does.
Only the input is yours; the rules, the AI checks and the gas alarm are the normal ones, and no order can switch the
alarm off. Values set by hand are labelled on screen and are not used for any KPI.

With the ESP32 connected, its room can be chosen too: simulated readings go in, and the **real fan, buzzer, LED and fan
lock react**. A reading you don't force stays real, and every simulated one is marked. Simulated gas is sent to the board,
whose own rule raises the alarm. It can only add gas, so it can never hide a real leak ([docs/SAFETY.md](docs/SAFETY.md)).
The production broker blocks all lab topics.

**One scenario, natively (developer mode):**

```bash
docker compose stop edge edge-kitchen edge-office
python -m venv .venv && .venv/Scripts/pip install -r edge/requirements.txt   # Linux/macOS: .venv/bin/pip
python -m edge.run --scenario lpg_leak --speed 20
```

**Live mode:** put your key in `.env` (`GEMINI_API_KEY=...`), set `AI_MODE=live`, then
`docker compose up -d node-red`. The quota guard keeps usage under 50% of the free-tier limits.

**Tests:** `python -m pytest -q` and `node --test tests/js/` (no Docker, no key).
**KPIs:** `docker compose stop edge edge-kitchen edge-office && python -m edge.kpi` → [results/KPI_REPORT.md](results/KPI_REPORT.md).
Building KPI + web-demo recording: `python -m edge.record_building` (rooms running). Load test: `python tools/load_test.py`.

## What is simulated and what is real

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
Firmware: [`firmware/esp32/`](firmware/esp32/); its gas rule and voice detector are unit-tested in CI.

| Our node (green LED = alarm armed) | Gas test: red alarm LED on |
|---|---|
| ![Our hand-wired ESP32 node](results/screenshots/hardware_board.png) | ![Gas test with an unlit lighter](results/screenshots/hardware_gas_alarm.png) |

<p align="center">
  <img src="results/screenshots/hw_gas_test.gif" width="280" alt="Real ESP32 node reacting to butane from an unlit lighter at the MQ-2 sensor — red alarm LED turns on locally in 200 ms"><br>
  <em>Unlit-lighter butane test on the real ESP32 node: local MQ-2 gas alarm latches in ~200 ms (no cloud, no AI in the loop).</em>
</p>

CO₂ and PM2.5 stay simulated and labelled, because real sensors
for them cost ₹1,500+ each and our parts budget is ₹500. Parts and pin map:
[docs/HARDWARE.md](docs/HARDWARE.md) · wiring and flashing: [docs/WIRING.md](docs/WIRING.md).
Because the room model and the forecaster share physics, Promise Ledger accuracy here is an upper
bound; with real sensors the gaps (and diagnoses) will be larger. One scenario (`clogged_fan`) breaks
that symmetry on purpose: it hides a weak fan inside the physics, and VayuMitra has to discover it.

### Honest notes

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

## Repository map

```
edge/          room model, sensors, safety rule, features, Air Audit, camera blur, run loop,
               building mode, Test Lab room, KPI runner, building recorder
node-red/      flows.json + lib/ (rules, correlate, rooms, building, trigger, context, forecast, ledger,
               prompt, gemini, quota, validate, policy, fallback, replay, pipeline) + public/ (building, room + Test Lab pages)
scenarios/     11 scenario stories (YAML), one with a hidden fault
buildings/     demo.yaml: which room plays which story, act by act
recorded/      every real Gemini prompt and answer
results/       KPI_REPORT.md, kpi.json, building_kpi.json, LOAD_TEST.md, screenshots
tests/         python/ (pytest), js/ (node --test, incl. red team, building and scenario fixtures),
               firmware/ (C++ tests of the ESP32 gas rule and voice detector)
firmware/      esp32/: finale sensor node (Arduino): sensors, local gas alarm + fan lock, MQTT
docs/          INTELLIGENCE, SAFETY, AI_PIPELINE, PROMISE_LEDGER, AIR_AUDIT, DEPLOYMENT, SCALING, HARDWARE,
               WIRING, KPI_METHOD
web-demo/      the no-install demo: recording + player (GitHub Pages builds it with tools/build_web_demo.py)
tools/         load test, MQTT access-rule check, web-demo build
grafana/ telegraf/ mosquitto/   stack configuration (mosquitto/production/: logins, access rules, TLS)
video/         the demo video, built in code (Remotion): script, scenes, screen recordings
```

## Roadmap to the finale (January 2027)

- Live demo on real hardware: ESP32 sensor node + Raspberry Pi 4 hub ([docs/HARDWARE.md](docs/HARDWARE.md)); a phone camera's people count feeds the occupancy rule.
- Kannada and Hindi answers (the language field already exists in the context).
- 20 scenarios with human 1–5 relevance ratings.
- Promises for AC and window-closing advice (needs an outdoor sensor and a thermal model).
- More ESP32 nodes = more rooms (the software already runs many rooms; each device only needs its own `ROOM_ID`).

## References

Thresholds and sources are listed in [docs/INTELLIGENCE.md](docs/INTELLIGENCE.md#thresholds-and-sources):
ASHRAE 62.1 practice for CO₂; Persily & de Jonge (2017) for CO₂ generation; NOAA heat index;
Magnus dew point; India NAAQS (CPCB) for PM2.5; WHO community noise guidelines; Winsen/Hanwei MQ-2
datasheet; India LPG emergency helpline 1906 (PMUY). Full reference list in our Round 1 proposal.
