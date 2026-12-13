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

**Demo video:** *(link added after rendering)* · **Screenshots:** [results/screenshots/](results/screenshots/) ·
**KPI report:** [results/KPI_REPORT.md](results/KPI_REPORT.md) · **Every real AI prompt and answer:** [recorded/](recorded/)

![Copilot UI](results/screenshots/copilot.png)

---

## What's different

| # | Idea | In one line | Proof |
|---|---|---|---|
| ★ | **Promise Ledger** | Physics forecasts every option; the AI may only quote those numbers; every action becomes a promise checked 10 min later; a broken promise is turned into a diagnosis ("as if 3 more people than counted") | [docs/PROMISE_LEDGER.md](docs/PROMISE_LEDGER.md), `node-red/lib/forecast.js`, `ledger.js`, KPI report |
| ★ | **Air Audit** | When the room empties, the CO₂ people left behind fades at the rate fresh air comes in: a free airflow meter (tracer-gas decay, ASTM E741). It measured a fan secretly set to 35% at 33%, said "service the fan", and recalibrated its own forecasts | [docs/AIR_AUDIT.md](docs/AIR_AUDIT.md), `edge/air_audit.py`, `scenarios/clogged_fan.yaml`, KPI report |
| 1 | **A safety path the AI can never touch** | The gas alarm fires on the edge in ~200 ms, works with the network down, and **locks the fan** (switching electrics in an LPG leak can spark) | `tests/python/test_safety.py`, 20 timed trials in the KPI report |
| 2 | **Physics room simulator** | Scenarios script *what happens* (people enter, gas leaks); a physics model produces the readings. We never type sensor values | `edge/room_model.py`, `scenarios/*.yaml` |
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
| Privacy | 0 faces detectable in 15 blurred snapshots (strict re-detection); raw images published: 0 |
| Data reduction | ~587,520 raw readings/day → ~79.2 event-driven AI calls/day; median prompt 1,108 tokens |
| AI latency (real Gemini, recorded) | median 1,890 ms, max 12,703 ms over 31 answers |
| **Air Audit** (hidden fault found from CO2 decay alone) | clogged_fan: fan secretly at **35%**, measured **33%** (error 2 points) at sim minute 23.8; weak_fan event: minute 23.8; false weak-fan alarms in other scenarios: 0 |
| Closed loop | fan_not_helping detected in crowded_meeting: yes |
| Unit tests | Python: 79 passed in 8.51s; JavaScript: 124 passed, 0 failed |

<!-- KPI:END -->

## Architecture

```mermaid
flowchart LR
  subgraph EDGE["Edge (Python · simulates the Raspberry Pi)"]
    RM[Physics room model] --> SENS[Simulated sensors<br/>SCD40 · PMS5003 · MQ-2 · INMP441 · reed switch]
    SENS --> SAFE[Gas safety rule<br/>alarm ~200 ms · fan locked]
    SENS --> FEAT[Feature engine<br/>trends · feels-like · people from CO₂<br/>Air Audit: real fan from CO₂ decay]
    CAM[Camera<br/>faces blurred on device]
  end
  subgraph STACK["Docker · MING stack"]
    MQ[(Mosquitto<br/>private broker)]
    NR[Node-RED<br/>correlation · AI · 3 checks · Promise Ledger]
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

The edge reads sensors, runs the gas rule locally and computes features. Node-RED turns features into
events (`rules.js`), asks Gemini only when something changes, checks every answer, sends approved fan
commands back to the edge, and records each action as a promise. Telegraf copies every MQTT message
into InfluxDB for Grafana. The Copilot UI talks MQTT over WebSockets.

## How it gets smart

1. **Raw readings** every 5 s (gas every 200 ms).
2. **Features** on the edge: 5-min trends, NOAA heat index, dew point, **people estimated from the CO₂
   mass balance**, voice activity, unusual-value scores, frozen/jumping sensor detection.
3. **Events** in Node-RED: 13 readable rules with persistence, hysteresis and confidence. Each rule
   lists its conditions in plain English, and those reasons travel with the event.
4. **AI decision**: ~350 tokens of context + a blurred photo → Gemini → three checks → action +
   **promise** (physics forecast) → checked 10 minutes later.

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
starts, or when someone asks a question. Faces are blurred on the edge, then re-scanned with a more
sensitive detector and blurred again if anything is still found. Only the blurred 640 px copy is saved,
and Gemini receives only that copy. The microphone reports only a noise level and a "speech share".

## Quick start

Requires Docker Desktop.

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
- **Copilot UI:** http://localhost:1880/copilot/
- **Grafana:** http://localhost:3000 (no login)
- **Node-RED flow:** http://localhost:1880

The edge container plays all 11 scenarios in a loop at 20× speed. **Replay mode** (default) answers
with the real Gemini responses recorded in `recorded/`, so no API key is needed.

**One scenario, natively (developer mode):**

```bash
docker compose stop edge
python -m venv .venv && .venv/Scripts/pip install -r edge/requirements.txt   # Linux/macOS: .venv/bin/pip
python -m edge.run --scenario lpg_leak --speed 20
```

**Live mode:** put your key in `.env` (`GEMINI_API_KEY=...`), set `AI_MODE=live`, then
`docker compose up -d node-red`. The quota guard keeps usage under 50% of the free-tier limits.

**Tests:** `python -m pytest -q` and `node --test tests/js/` (no Docker, no key).
**KPIs:** `docker compose stop edge && python -m edge.kpi` → [results/KPI_REPORT.md](results/KPI_REPORT.md).

## What is simulated and what is real

| Simulated (Round 2) | Real |
|---|---|
| **Sensor readings**, from a physics room model (`edge/room_model.py`) with datasheet noise and scripted faults | All software: edge safety rule, features, correlation, AI pipeline, checks, Promise Ledger, UI, MING stack |
| Camera: public-domain stock photos (credits in `assets/photos/CREDITS.md`) | Face blurring and its verification |
| Fan, buzzer and LED (state only) | **Gemini answers**: real API calls, recorded and replayed |

The code reads sensors through a `SensorSource` interface. For the finale the same code runs on a
Raspberry Pi with real sensors: [docs/HARDWARE.md](docs/HARDWARE.md) (wiring, pin map, parts).
Because the room model and the forecaster share physics, Promise Ledger accuracy here is an upper
bound; with real sensors the gaps (and diagnoses) will be larger. One scenario (`clogged_fan`) breaks
that symmetry on purpose: it hides a weak fan inside the physics, and VayuMitra has to discover it.

## Repository map

```
edge/          room model, sensors, safety rule, features, Air Audit, camera blur, run loop, KPI runner
node-red/      flows.json + lib/ (rules, correlate, trigger, context, forecast, ledger,
               prompt, gemini, quota, validate, policy, fallback, replay, pipeline) + public/ (UI)
scenarios/     11 scenario stories (YAML), one with a hidden fault
recorded/      every real Gemini prompt and answer
results/       KPI_REPORT.md, kpi.json, screenshots
tests/         python/ (pytest) and js/ (node --test, incl. red team and scenario fixtures)
docs/          INTELLIGENCE, SAFETY, AI_PIPELINE, PROMISE_LEDGER, AIR_AUDIT, HARDWARE, KPI_METHOD
grafana/ telegraf/ mosquitto/   stack configuration
video/         storyboard and assets for the demo video
```

## Roadmap to the finale (January 2027)

- Real sensors on a Raspberry Pi ([docs/HARDWARE.md](docs/HARDWARE.md)); camera people count feeds the occupancy rule.
- Kannada and Hindi answers (the language field already exists in the context).
- 20 scenarios with human 1–5 relevance ratings.
- Promises for AC and window-closing advice (needs an outdoor sensor and a thermal model).
- ESP32 sensor nodes for more rooms.

## References

Thresholds and sources are listed in [docs/INTELLIGENCE.md](docs/INTELLIGENCE.md#thresholds-and-sources):
ASHRAE 62.1 practice for CO₂; Persily & de Jonge (2017) for CO₂ generation; NOAA heat index;
Magnus dew point; India NAAQS (CPCB) for PM2.5; WHO community noise guidelines; Winsen/Hanwei MQ-2
datasheet; India LPG emergency helpline 1906 (PMUY). Full reference list in our Round 1 proposal.
