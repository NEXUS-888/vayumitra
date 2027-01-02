# How each KPI is measured

Everything comes from one command, run against the full Docker stack:

```
docker compose up -d && docker compose stop edge edge-kitchen edge-office
python -m edge.kpi            # writes results/kpi.json and results/KPI_REPORT.md
```

The runner (`edge/kpi.py`) plays all 13 scenarios through the real edge code, MQTT, Node-RED
(correlation, AI pipeline, checks, ledger) and back to the edge, listens to every topic, and asks the
fixed questions in `QUESTIONS` through the Copilot's `ask` topic. AI answers come from
`recorded/*.json` (replay of real Gemini calls). Numbers in the README and PPT are copied from the
report, never typed by hand.

## Official KPIs

**Edge Anomaly Response.** 20 real-time trials (`safety_trial`): the room model starts just below
the alarm level with an active leak, and the MQ-2 is sampled at the real 5 Hz. Latency = wall-clock
time from the first sample past the threshold to buzzer ON (`time.perf_counter_ns`), so it includes
the 2-sample debounce. 15 trials publish to the running broker; 5 point at a port with no broker
(MQTT down). We also count fan relay switches during the alarm (must be 0). Target: < 1,000 ms,
works offline.

**Structured Output Integrity.** From every `ai/audit` message:
- share of all decisions whose final answer passed schema + grounding + policy (target 100%);
- share of real AI answers that passed on the first try, and that were grounded (target ≥ 95%);
- number of rule-based fallbacks and why;
- fan commands sent while the gas alarm was on (target 0), and forbidden actions shown;
- the red-team suite: 31 bad answers, all must be blocked (target 100%).

**GenAI Contextual Relevance.** Per scenario, over the real AI answers (not fallbacks): the answer
names the expected cause (one of the scenario's `cause_keywords`), proposes the required action types
(or one of `actions_any`), never a forbidden one, and uses the expected room status. A scenario
passes only if all of these hold. Target ≥ 90%. A column for human 1–5 ratings is left empty for the
finale.

## Bonus KPIs

- **Event correlation accuracy:** detected vs expected events per scenario (`expected.events`,
  `allowed_events`); recall, precision, and the simulated minute each event started.
- **Promise Ledger accuracy:** resolved promises: kept / broken / not followed; accuracy = kept ÷
  (kept + broken); mean absolute error in ppm. Window advice counts as tested only if the window was open for at least 80%
  of the 10 minutes. We added that rule on 2026-12-30, after a run blamed "more people" when the window had been opened late;
  it moved three "broken" promises to "not followed". See `docs/PROMISE_LEDGER.md` for why this is an upper
  bound in simulation.
- **Privacy:** every blurred snapshot from the run (still on disk) and every snapshot published in the
  web demo (`web-demo/snapshots/`) is re-scanned with both face detectors (YuNet + Haar, plain and contrast-boosted image)
  (`camera.count_faces_strict`); target 0 faces. Raw images published: 0 (only file names
  travel over MQTT; Gemini receives only the blurred file).
- **Data reduction:** raw readings (9 values every 5 s + gas at 5 Hz) vs event-driven AI calls,
  scaled to a day; median prompt tokens per call.
- **AI latency:** real Gemini response time, measured during the record run and saved in
  `recorded/`.
- **Closed loop:** `fan_not_helping` detected in `crowded_meeting`.
- **Air Audit (hidden-fault discovery):** `clogged_fan` hides the real fan strength in the room physics
  (`fan_efficiency`, also copied to `expected.hidden_truth`, which only the KPI runner reads). We report
  the hidden %, the measured %, the error in points, when `weak_fan` started, and how many other
  scenarios raised a false `weak_fan` (target 0). Method: [AIR_AUDIT.md](AIR_AUDIT.md).

## Building KPI

`python -m edge.record_building` (stack up, the 3 rooms running) records one full loop of the demo
building (`buildings/demo.yaml`, 6 acts, ~12 min) from the live stack and writes
`results/building_kpi.json`:

- **Acts correct:** for each act, the building events that *should* start are derived from the
  scenario files (any scenario with `expected.alarm` → `building_gas_alert`; the same shared-type
  event expected in 2+ rooms → `shared_<type>`) and compared with the building events that did start.
- **Fan commands during a building alert:** every `cmd/fan` sent to any room while a building gas
  alert is active (target 0).
- **Alert delay:** from a room's edge gas alarm to the building alert (ms, wall clock).
- **AI decisions in all rooms:** how many passed all three checks.

The same recording becomes the web demo (`web-demo/stream.json`).

## Rules alone against VayuMitra with Gemini

`tests/note_cases.json` holds 8 rooms with a typed note and a pass rule for each, written before any answer was recorded.
`node tools/compare_ai.js` answers every room twice, with the same rules, limits and checks: once with the rule-based answer
(`fallback.js`) and once with the saved Gemini answer. Both are graded by the same code. Result, failures included:
[AI_VS_RULES.md](../results/AI_VS_RULES.md).

## Load test and access rules

- `python tools/load_test.py`: N fake rooms replay real simulator streams through the whole stack at
  20× real time; reports message rate, event delay (feature message → event), AI decisions and their
  checks, and CPU / memory per container. → `results/LOAD_TEST.md`, [SCALING.md](SCALING.md).
- `python tools/check_mqtt_acl.py`: 13 allowed and forbidden actions against the production broker
  rules. → [DEPLOYMENT.md](DEPLOYMENT.md#security-for-a-real-building).

## Recording the AI answers (once)

```
# 1. Record (real Gemini calls). Stop the edge container first: the runner plays the edge itself.
#    .env: AI_MODE=record, then:
docker compose stop edge edge-kitchen edge-office && docker compose up -d node-red
python -m edge.kpi --speed 6 --no-latency --mode-label record --only crowded_meeting --out kpi_record_crowded_meeting
#    ...one scenario per run (each ~5-8 min). Re-running a scenario reuses saved answers.

# 2. Final report in replay mode (no key needed). .env: AI_MODE=replay, then:
docker compose up -d node-red
python -m edge.kpi --save-parts --only crowded_meeting      # first part: also runs the 20 safety trials
python -m edge.kpi --save-parts --no-latency --only lpg_leak   # later parts: skip the trials
python -m edge.kpi --from-parts --mode-label replay         # one report from all saved parts
```

The record run is throttled by the quota guard (≤ 50% of the free-tier limits) and resumable. At 6×
speed, AI calls are spaced out enough to stay under the 2-per-minute budget. If Google returns 5xx
errors, the guard skips that model for 60 s and tries the other one; nothing is retried in a loop.
