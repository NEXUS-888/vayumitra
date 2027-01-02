# Proof: every main claim, and how to check it

*Written by `node tools/verify_claims.js --write`. Do not edit by hand.*

Don't take our word for it. With Node 20 or newer, and nothing else to install:

```
git clone https://github.com/NEXUS-888/vayumitra.git && cd vayumitra
node tools/verify_claims.js
```

It recomputes the results from raw files and prints PASS or FAIL for each claim. GitHub Actions runs it on every push.
AI reviewers can read the same list as data in [results/claims.json](results/claims.json).

**How strong is each proof?**

- **recomputed**: Recomputed now from raw files in the repo.
- **measured**: Measured earlier by our script; the raw data is saved, but repeating it needs the full stack.
- **physical**: Photos and a clip only; a repo cannot prove it.

| Claim | Result | Proof | What it does not show | Evidence |
|---|---|---|---|---|
| The gas alarm fires in under a second, with no AI and no network | median 200 ms, slowest 206.8 ms, 20 of 20 trials fired, 5 of them with the network down | measured | Timed on the simulated gas sensor. The real ESP32 board runs the same rule in its own firmware (see esp32-board). | [results/kpi.json](results/kpi.json)<br>[edge/safety.py](edge/safety.py)<br>[tests/python/test_safety.py](tests/python/test_safety.py) |
| During a gas alert no fan is switched, by the AI or by anything else | 0 fan commands and 0 locked fans switched in 21,658 recorded messages | recomputed | Counted in one recorded 10-minute loop of the simulated building, which has two gas alerts. | [web-demo/stream.json](web-demo/stream.json)<br>[edge/actuators.py](edge/actuators.py)<br>[node-red/lib/policy.js](node-red/lib/policy.js) |
| Unsafe or invented AI answers are blocked | 31 of 31 deliberately bad answers blocked | recomputed | We wrote the bad answers ourselves. The checks cover format, numbers and actions, not every word. | [tests/js/bad_responses.json](tests/js/bad_responses.json)<br>[tests/js/adversarial.test.js](tests/js/adversarial.test.js)<br>[node-red/lib/validate.js](node-red/lib/validate.js) |
| Every Gemini answer we show passes the format, number and safety checks | 41 of 41 shown answers pass when checked again; of 44 answers asked for, 38 passed on the first try and 3 were refused (the rules answered instead) | recomputed | Each file has the full prompt, answer, model and time, but a repo cannot prove that Google sent it. The checks do not judge ordinary words (README, Honest notes). | [recorded](recorded)<br>[node-red/lib/validate.js](node-red/lib/validate.js) |
| The AI does something fixed rules cannot: it follows what people tell the room | rooms with a typed note: rules alone 2 of 8 right, VayuMitra with Gemini 6 of 8 right | recomputed | We wrote these cases to show this one ability, and asked each once. For routine events the rules alone often choose the same action. | [results/AI_VS_RULES.md](results/AI_VS_RULES.md)<br>[tests/note_cases.json](tests/note_cases.json)<br>[recorded/occupant_notes.json](recorded/occupant_notes.json)<br>[tools/compare_ai.js](tools/compare_ai.js) |
| It detects the right events in every scenario (cooking, fire, LPG, smog, stale air...) | 13 of 13 scenarios give the expected events and nothing extra | recomputed | We wrote both the scenarios and the rules. No outside test set yet. | [tests/js/scenarios.test.js](tests/js/scenarios.test.js)<br>[tests/js/fixtures](tests/js/fixtures)<br>[node-red/lib/rules.js](node-red/lib/rules.js) |
| The AI names the right cause and gives the right advice | 13 of 13 scenarios | measured | Scored by keywords and expected actions, not by independent people. | [results/KPI_REPORT.md](results/KPI_REPORT.md)<br>[docs/KPI_METHOD.md](docs/KPI_METHOD.md)<br>[edge/kpi.py](edge/kpi.py) |
| Fan and window advice becomes a forecast that is checked 10 minutes later, and misses are shown | 15 promises: 2 kept, 1 broken and explained, 12 could not be tested; all 15 verdicts agree when recomputed | recomputed | A small sample, and the simulator uses the same physics as the forecast, so do not read it as real-world accuracy. | [web-demo/stream.json](web-demo/stream.json)<br>[node-red/lib/ledger.js](node-red/lib/ledger.js)<br>[docs/PROMISE_LEDGER.md](docs/PROMISE_LEDGER.md) |
| It finds a weak fan nobody told it about | the simulated fan was secretly set to 35%; VayuMitra measured 33% | recomputed | One simulated fan, not yet a real clogged one. We also check that the secret value never appears in the recorded messages. | [scenarios/clogged_fan.yaml](scenarios/clogged_fan.yaml)<br>[edge/air_audit.py](edge/air_audit.py)<br>[web-demo/stream.json](web-demo/stream.json)<br>[docs/AIR_AUDIT.md](docs/AIR_AUDIT.md) |
| One laptop handles the message rate of thousands of rooms | the rate of 5,000 rooms, median event delay 84.7 ms | measured | 250 simulated rooms played 20x faster, not thousands of real devices. | [results/load_test.json](results/load_test.json)<br>[tools/load_test.py](tools/load_test.py)<br>[docs/SCALING.md](docs/SCALING.md) |
| The gas alarm also works on a real ESP32 board with a real gas sensor | photos, a clip and the firmware are here; its gas rule is unit-tested in GitHub Actions | physical | The 200 ms on the board was read from its serial log, which is not saved in this repo. CO₂ and PM2.5 are simulated even with the board. | [results/screenshots/hw_gas_test.gif](results/screenshots/hw_gas_test.gif)<br>[results/screenshots/hardware_board.png](results/screenshots/hardware_board.png)<br>[firmware/esp32/vayumitra_node/gas_rule.h](firmware/esp32/vayumitra_node/gas_rule.h)<br>[tests/firmware/test_gas_rule.cpp](tests/firmware/test_gas_rule.cpp) |
| The logic is tested | 248 JavaScript tests passed, 0 failed (Python and firmware tests run in GitHub Actions) | recomputed | These are our own tests. | [tests](tests)<br>[.github/workflows/tests.yml](.github/workflows/tests.yml) |
| Every file our documents point to exists | 17 documents checked, no broken file links | recomputed | Web links are not checked. | [README.md](README.md)<br>[docs](docs) |

## What is simulated

All results above use **simulated sensors** (a physics model of a room, `edge/room_model.py`), except the ESP32 row.
The Gemini answers are saved from real API calls and replayed. More in the [README](README.md#what-is-real-and-what-is-simulated).
