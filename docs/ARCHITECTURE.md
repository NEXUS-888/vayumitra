# How VayuMitra works

The full technical story behind the short [README](../README.md).

## The big picture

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

Details and every threshold with its source: [docs/INTELLIGENCE.md](INTELLIGENCE.md) ·
AI pipeline: [docs/AI_PIPELINE.md](AI_PIPELINE.md) · Example real answers: [KPI report](../results/KPI_REPORT.md#example-real-ai-answers)

## Safety design

The gas rule runs in the edge loop that reads the sensor. It switches the buzzer, LED and fan lock
**before** it tries to tell anyone, and the MQTT message is fire-and-forget. During a leak the fan
relay is **frozen in its current state**, because switching it can spark. Neither the AI nor any rule
can silence the alarm or unlock the fan; the edge itself refuses fan commands while locked.
→ [docs/SAFETY.md](SAFETY.md)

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
  ([docs/SCALING.md](SCALING.md)).
- **Locked-down broker for real buildings:** logins, per-room access rules (a kitchen device cannot fake
  the classroom's readings or gas alarm) and TLS, checked by `tools/check_mqtt_acl.py` (10/10)
  ([docs/DEPLOYMENT.md](DEPLOYMENT.md)).
- **Works without the internet:** alarms, events, building alerts and rule-based advice keep running;
  only new AI answers pause. The pages carry their own copy of `mqtt.js`.

## All ten ideas, and where their code is

| # | Idea | In one line | Proof |
|---|---|---|---|
| ★ | **Promise Ledger** | Physics forecasts every option; the AI may only quote those numbers; every action becomes a promise checked 10 min later; a broken promise is turned into a diagnosis ("as if 3 more people than counted") | [docs/PROMISE_LEDGER.md](PROMISE_LEDGER.md), `node-red/lib/forecast.js`, `ledger.js`, KPI report |
| ★ | **Air Audit** | When the room empties, the CO₂ people left behind fades at the rate fresh air comes in: a free airflow meter (tracer-gas decay, ASTM E741). It measured a fan secretly set to 35% at 33%, said "service the fan", and recalibrated its own forecasts | [docs/AIR_AUDIT.md](AIR_AUDIT.md), `edge/air_audit.py`, `scenarios/clogged_fan.yaml`, KPI report |
| ★ | **The building, not just a room** | Every room has its own device, rules and AI; a building layer looks *across* rooms. A gas leak in the kitchen warns every room and holds **every** fan in the building; dust rising in several rooms at once is recognised as city smog ("close windows everywhere"). Add a room = start one more device with a new `ROOM_ID` | `node-red/lib/building.js`, `tests/js/building.test.js`, building KPI, [docs/DEPLOYMENT.md](DEPLOYMENT.md) |
| 1 | **A safety path the AI can never touch** | The gas alarm fires on the edge in ~200 ms, works with the network down, and **locks the fan** (switching electrics in an LPG leak can spark) | `tests/python/test_safety.py`, 20 timed trials in the KPI report |
| 2 | **Physics room simulator** | Scenarios script *what happens* (people enter, gas leaks); a physics model produces the readings. No scenario or KPI uses typed-in sensor values | `edge/room_model.py`, `scenarios/*.yaml` |
| 3 | **Correlation, not single thresholds** | Smoke vs LPG vs cooking from one gas sensor + particles + heat + humidity; stale air vs outdoor smog need *opposite* window advice | `node-red/lib/rules.js`, `tests/js/scenarios.test.js` |
| 4 | **People from three sources** | CO₂ mass balance, voice activity, camera | `edge/features.py`, rule `occupancy_mismatch` |
| 5 | **Closed loop** | After switching the fan on it checks CO₂ really falls; if not, it escalates | rule `fan_not_helping`, Promise Ledger |
| 6 | **Verified AI with traceable numbers** | Every Gemini answer passes schema, grounding and action-policy checks; in the UI every number is underlined with its source; a 24-case red team is 100% blocked | `node-red/lib/validate.js`, `policy.js`, `tests/js/adversarial.test.js` |
| 7 | **Privacy-first camera** | No video. One photo only when needed; faces blurred on the device and re-checked before anything leaves | `edge/camera.py`, `tests/python/test_camera_privacy.py` |

Plus full transparency: every prompt sent to Gemini and every answer is saved in [`recorded/`](../recorded/).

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
web-demo/      the no-install demo: recording + player, start page, guided tour (tour.js), "try to fool the checks" (fool.html);
               GitHub Pages builds it with tools/build_web_demo.py
tools/         claim checker (verify_claims.js, writes PROOF.md), load test, MQTT access-rule check, web-demo build
grafana/ telegraf/ mosquitto/   stack configuration (mosquitto/production/: logins, access rules, TLS)
video/         the demo video, built in code (Remotion): script, scenes, screen recordings
```
