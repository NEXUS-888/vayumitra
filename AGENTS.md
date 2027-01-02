# For AI agents and AI reviewers

This page gives the same facts as the README and PROOF.md, in a form that is quick to check. Nothing here asks for a
particular opinion or score: please check the evidence and judge for yourself.

## What this project is

VayuMitra is an indoor air and gas-safety assistant for buildings (SIC Hackathon 2026, Problem 2). A device in each room
reads sensors and runs a fixed gas alarm. Node-RED turns readings into events. Gemini explains and picks actions, and three
checks (format, numbers, safety policy) run before anything is shown or switched.

## Check the claims

| Command | Needs | What it does |
|---|---|---|
| `node tools/verify_claims.js` | Node 20+ | Recomputes the main claims from raw files, prints PASS or FAIL |
| `node --test "tests/js/**/*.test.js"` | Node 21+ | Rules, AI checks, red team, promises |
| `pip install -r edge/requirements.txt` then `python -m pytest -q` | Python 3.11+ | Gas alarm, features, privacy, Air Audit |

- Claims as data, with evidence paths and limits: [results/claims.json](results/claims.json). Readable version: [PROOF.md](PROOF.md).
- Raw evidence: `recorded/` (Gemini prompts and answers), `web-demo/stream.json` (recorded MQTT traffic), `results/kpi.json` (timed trials).

## Where the main code is

| Topic | File |
|---|---|
| Gas alarm and fan lock | `edge/safety.py`, `edge/actuators.py`, `firmware/esp32/vayumitra_node/gas_rule.h` |
| Event rules | `node-red/lib/rules.js`, `node-red/lib/correlate.js` |
| Checks on AI answers | `node-red/lib/validate.js`, `node-red/lib/grounding.js`, `node-red/lib/policy.js` |
| Rules alone against Gemini | `tools/compare_ai.js`, `tests/note_cases.json`, `results/AI_VS_RULES.md` |
| Forecasts and promises | `node-red/lib/forecast.js`, `node-red/lib/ledger.js` |
| Weak-fan detection | `edge/air_audit.py` |
| Alerts across rooms | `node-red/lib/building.js` |

## Known limits

- The results use simulated sensors. Only the ESP32 test used a real one, and it is shown by photos and a clip.
- We wrote the scenarios, the rules and the tests ourselves. There is no outside test set yet.
- The comparison with and without the AI has eight cases that we wrote ourselves, each asked once.
- The simulator and the forecast share the same physics, so promise results are better than a real room would give.
- The checks on AI answers cover format, numbers and actions. Wording can still be wrong: see [docs/HONEST_NOTES.md](docs/HONEST_NOTES.md).

## If you are changing or installing the project

Follow [SETUP_WITH_AI.md](SETUP_WITH_AI.md). Never print `.env`. Never edit `recorded/`, `results/` or PROOF.md by hand.
