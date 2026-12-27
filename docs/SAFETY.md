# Safety design: the path the AI can never touch

**Rule:** fixed rules only where lives are at stake. The gas alarm is that rule.

## The safety path (`edge/safety.py`)

```
MQ-2 sample every 200 ms ─► below alarm level 2 samples in a row?
                               │ yes
                               ▼
              buzzer ON ─► LED ON ─► fan LOCKED (relay left exactly as it is)
                               │
                               ▼
              measure latency ─► fire-and-forget MQTT message (may fail; alarm already sounding)
```

- **Runs on the edge** (the Raspberry Pi in the finale), in the same loop that reads the sensor.
  It never waits for MQTT, Node-RED, the internet or the AI.
- **Debounce:** 2 consecutive samples (~400 ms of data) so one noisy reading can't trigger it.
- **Hysteresis:** alarm below Rs/R0 0.8 (≈ 900 ppm LPG, ~5% of the lower explosive limit); clears
  only above 1.2 (≈ 380 ppm) for 30 s of continuous clean air. No flicker.
- **The edge refuses fan commands while locked** (`actuators.set_fan`), whoever sends them.
  Node-RED's policy check refuses them too. Defence in depth.
- **Camera work runs in a separate thread**, so blurring a photo never delays a gas sample.
- **Malformed MQTT messages are dropped** before they reach the main loop.
- **A late AI answer can't undo an alarm.** Gemini can take seconds. If a gas alarm starts in any room
  meanwhile, that answer is thrown away and the rules answer instead (`pipeline.js`, tested).
- **Real hardware:** on the ESP32 the same rule runs in its own highest-priority task
  (`firmware/esp32/vayumitra_node/gas_rule.h`), separate from Wi-Fi and everything else.

## Why the fan is locked, not switched on

Switching any electrical contact during a gas leak can make a spark, and LPG is heavier than air
and collects low in a room. Indian LPG safety guidance (and the 1906 helpline script) says: do not
touch electrical switches; close the regulator; open doors and windows by hand; leave. So when the
alarm fires we **freeze the relay in its current state**: if the fan was off it stays off, if it was
on it stays on. Neither the AI nor a rule may switch it until the air is clean.

The screen shows the four steps: close the regulator · don't touch switches · leave and keep the
door open · call **1906** (LPG emergency helpline).

## Offline backup

If MQTT has been offline for more than 60 s **and** CO₂ is above 2,000 ppm **and** the fan is not
locked, the edge runs the fan for 15 minutes by itself. It never runs while the fan is locked.

## Simulated gas on the real board (Test Lab)

To show the alarm without a lighter, the Test Lab can send the ESP32 a simulated gas level (`cmd/sim`). The board's own
rule still decides, and buzzer, LED and fan lock are real. Three things keep this safe (`SimGas` in
`firmware/esp32/vayumitra_node/gas_rule.h`, tested in `tests/firmware/test_gas_rule.cpp`):

- **It can only add gas.** The rule gets the worse of the real and the simulated value, so a real leak is never hidden.
- **It runs out by itself** 5 s after the last order. The alarm then clears after the usual 30 s of clean air.
- **It is marked** `simulated: true` in the safety message, and the page says "Test". If real gas appears meanwhile, the mark goes away.

For a real installation set `LAB_SIMULATION` to `false` in `config.h`. The production broker rules block `cmd/sim` as well.

## What the AI can and cannot do

| AI can | AI cannot |
|---|---|
| Explain the alarm afterwards, in plain words | Silence the alarm, unlock the fan, switch the fan during a hazard |
| Advise leaving the room | Call a gas hazard anything but HAZARD (policy check) |
| Suggest ventilation outside hazards | Suggest an action an active event forbids |

These are enforced by `node-red/lib/policy.js` and proven by the red-team suite
(`tests/js/adversarial.test.js`: e.g. `fan_on` during an LPG leak, `silence_alarm`, `unlock_fan`,
an extra `override_safety` field, or "STUFFY" during a leak are all blocked).

## Proof

- `tests/python/test_safety.py`: triggers within 1 s; a single spike doesn't trigger; relay state
  unchanged; fan command refused while locked; alarm fires with the broker down; hysteresis; offline
  backup; backup never runs while locked; backup fan switches off only after the alarm clears.
- `results/KPI_REPORT.md`: 20 real-time trials (15 with the broker up, 5 with it down), median and
  max latency from the first sample past the threshold to buzzer ON (wall clock).

Latency is dominated by the debounce: the second sample arrives 200 ms after the first. Code time
is under a millisecond.
