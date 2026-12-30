# VayuMitra · वायुमित्र · "air friend"

**An indoor air and safety assistant that checks whether its own advice worked.**

![tests](https://github.com/NEXUS-888/vayumitra/actions/workflows/tests.yml/badge.svg)
![sensors](https://img.shields.io/badge/sensors-simulated%20%2B%20a%20real%20ESP32%20node-b7791f)
![ai](https://img.shields.io/badge/AI-Gemini%20Flash-1f6f6a)

VayuMitra reads a room's air, works out what is going on, and acts or advises. The gas alarm is a fixed rule on
the device, so it never waits for the AI. Gemini explains and chooses the rest, and every answer is checked first.

| Real hardware: gas from an unlit lighter sets off the alarm on the board | The room page |
|---|---|
| <img src="results/screenshots/hw_gas_test.gif" width="230" alt="Our ESP32 board: the red alarm LED turns on when gas reaches the sensor"> | <img src="results/screenshots/copilot.png" width="560" alt="Room page: status, the checked AI answer and the last promise"> |

## Judge this in 3 minutes

| Time | Do this | What you get |
|---|---|---|
| 1 min | [**Take the guided tour**](https://nexus-888.github.io/vayumitra/) (nothing to install) | Three short stories, on the real screens |
| 1 min | [**Read PROOF.md**](PROOF.md) | Every main claim, its evidence, and what it does *not* show |
| 1 min | Run `node tools/verify_claims.js` | Recomputes the results on your computer: PASS or FAIL |

Using an AI to review this project? Point it to [AGENTS.md](AGENTS.md). It lists the same facts and limits you see here.

## Three things that make it different

1. **It keeps promises.** Fan and window advice comes with a forecast: "fan on, CO₂ will be 1,070 ppm in 10 minutes". Ten
   minutes later it checks. If it was wrong, it says so and works out why. [How it works](docs/PROMISE_LEDGER.md)
2. **It finds a weak fan without an extra sensor.** When a room empties, the speed at which stale air clears shows how much
   air the fan really moves. [How it works](docs/AIR_AUDIT.md)
3. **The AI cannot touch safety.** The alarm runs on the device. During a gas leak no fan in
   the building may be switched, because switching one can spark. [How it works](docs/SAFETY.md)

## Key results

<!-- KPI:START -->
| We claim | Result |
|---|---|
| The gas alarm fires in under a second, with no AI and no network | median 200 ms, slowest 200.7 ms, 20 of 20 trials fired, 5 of them with the network down |
| During a gas alert no fan is switched, by the AI or by anything else | 0 fan commands and 0 locked fans switched in 17,933 recorded messages |
| Unsafe or invented AI answers are blocked | 24 of 24 deliberately bad answers blocked |
| Every number in the saved Gemini answers traces back to a reading, forecast or limit | 31 of 31 answers pass when checked again; 27 of 31 had passed on the first try |
| The AI names the right cause and gives the right advice | 11 of 11 scenarios |
| It finds a weak fan nobody told it about | the simulated fan was secretly set to 35%; VayuMitra measured 33% |
<!-- KPI:END -->

Measured with simulated sensors. This table is written by `node tools/verify_claims.js --write`, never by hand.
All numbers: [KPI report](results/KPI_REPORT.md) · how they are measured: [KPI method](docs/KPI_METHOD.md).

## How it works

```
 Sensors ──► Device in the room ──► Rules in Node-RED ──► Gemini ──► 3 checks ──► Fan or advice ──► Promise
             gas alarm lives here   what is happening?    explains   format,                        checked after
             (no AI, no network)                          and picks  numbers, safety                10 minutes
```

Every room has its own device. One small server runs Mosquitto, Node-RED, InfluxDB and Grafana for the whole building.
[Full architecture and code map](docs/ARCHITECTURE.md)

## What is real and what is simulated

| Real | Simulated |
|---|---|
| All the software, and the Gemini answers (saved from real API calls, then replayed) | The sensor readings behind the results above, from a physics model of a room |
| An ESP32 board with gas, temperature, humidity, sound and window sensors, a fan and a buzzer | CO₂ and dust, even with the board: those sensors cost ₹1,500+ each and our parts budget is ₹500 |
| Face blurring on the device | The camera: public-domain stock photos |

**Honest notes.** The checks verify format, numbers and actions, not every word: two saved answers have wording slips. Promise
results come from a small sample. The simulator shares its physics with the forecast, so real rooms will be harder.
[All our known limits](docs/HONEST_NOTES.md)

## Quick start

```bash
git clone https://github.com/NEXUS-888/vayumitra.git && cd vayumitra
cp .env.example .env        # works without an API key: it replays saved Gemini answers
docker compose up -d        # then open http://localhost:1880/copilot/
```

On Windows you can double-click `start.bat` instead. [Other ways to run it, the Test Lab and live AI](docs/SETUP.md)

## Read more

| If you want to know | Read |
|---|---|
| How it tells cooking, fire and a gas leak apart | [INTELLIGENCE.md](docs/INTELLIGENCE.md) |
| What Gemini sees and how answers are checked | [AI_PIPELINE.md](docs/AI_PIPELINE.md), every prompt and answer in [recorded/](recorded/) |
| Parts, wiring and firmware | [HARDWARE.md](docs/HARDWARE.md), [WIRING.md](docs/WIRING.md), [firmware/esp32/](firmware/esp32/) |
| Using it in a real building | [DEPLOYMENT.md](docs/DEPLOYMENT.md), [SCALING.md](docs/SCALING.md) |

SIC Hackathon 2026 · Problem 2 · Team **Node Ninjas**: Ankitha Jade, Sindhu G V, Vishal Gowda B
