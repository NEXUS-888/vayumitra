# How each KPI is measured

Everything comes from one command, run against the full Docker stack:

```
docker compose up -d && docker compose stop edge
python -m edge.kpi            # writes results/kpi.json and results/KPI_REPORT.md
```

The runner (`edge/kpi.py`) plays all 10 scenarios through the real edge code, MQTT, Node-RED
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
- the red-team suite: 22 bad answers, all must be blocked (target 100%).

**GenAI Contextual Relevance.** Per scenario, over the real AI answers (not fallbacks): the answer
names the expected cause (one of the scenario's `cause_keywords`), proposes the required action types
(or one of `actions_any`), never a forbidden one, and uses the expected room status. A scenario
passes only if all of these hold. Target ≥ 90%. A column for human 1–5 ratings is left empty for the
finale.

## Bonus KPIs

- **Event correlation accuracy:** detected vs expected events per scenario (`expected.events`,
  `allowed_events`); recall, precision, and the simulated minute each event started.
- **Promise Ledger accuracy:** resolved promises: kept / broken / not followed; accuracy = kept ÷
  (kept + broken); mean absolute error in ppm. See `docs/PROMISE_LEDGER.md` for why this is an upper
  bound in simulation.
- **Privacy:** every blurred snapshot from the run is re-scanned with three extra-sensitive face
  detectors (`camera.count_faces_strict`); target 0 faces. Raw images published: 0 (only file names
  travel over MQTT; Gemini receives only the blurred file).
- **Data reduction:** raw readings (9 values every 5 s + gas at 5 Hz) vs event-driven AI calls,
  scaled to a day; median prompt tokens per call.
- **AI latency:** real Gemini response time, measured during the record run and saved in
  `recorded/`.
- **Closed loop:** `fan_not_helping` detected in `crowded_meeting`.

## Recording the AI answers (once)

```
# .env: AI_MODE=record, then: docker compose up -d node-red
python -m edge.kpi --speed 8 --no-latency --mode-label record --out kpi_record
# .env: AI_MODE=replay, then: docker compose up -d node-red
python -m edge.kpi
```

The record run is throttled by the quota guard (≤ 50% of the free-tier limits) and resumable.
