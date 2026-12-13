# The Air Audit

> **The CO₂ people breathe out is a free airflow meter.**

## The problem nobody's sensors see

Every ventilation decision rests on one assumption: *how much fresh air does the fan really move?*
A clogged filter, a slipping belt or a blocked duct can cut that in half, and no CO₂, temperature
or humidity sensor reports it. The room just stays stuffy, and an AI copilot keeps saying "turn the
fan on", forecasting a drop that never comes.

The Promise Ledger ([PROMISE_LEDGER.md](PROMISE_LEDGER.md)) notices the broken promise, but on its
own it can't say *why*. "CO₂ is 250 ppm above the forecast" fits two stories: more people than
counted, or a weaker fan. The Air Audit separates them by measuring the fan.

## The method: tracer-gas decay, with a tracer that costs nothing

Building engineers measure ventilation by releasing a tracer gas and timing how fast it fades
(the *concentration decay* method, ASTM E741). We use the CO₂ the people left behind.

In an empty room nothing adds CO₂, so it fades toward the outdoor level:

```
C(t) − C_out = (C₀ − C_out) · e^(−λ t)          λ = air changes per minute
ln(C − C_out) = ln(C₀ − C_out) − λ t             a straight line: its slope is −λ
```

So a least-squares line through `ln(C − C_out)` over 5 minutes gives the **real** air-change rate.
With the window shut and the fan on:

```
fan delivers (%) = (measured − leakage) / rated fan airflow × 100
```

Code: [`edge/air_audit.py`](../edge/air_audit.py) (about 150 lines, plain English comments).
Tests: [`tests/python/test_air_audit.py`](../tests/python/test_air_audit.py).

## When a test runs, and when it refuses

A test runs by itself, with no button, when **all** of these hold for 5 minutes:

| Condition | Why |
|---|---|
| The microphone has heard nobody for 2 minutes | An empty room: nobody adds CO₂ |
| Clean air: no smoke or gas, particles not rising | A flame makes CO₂ too and would spoil the test |
| Window and fan unchanged | One ventilation state per test |
| CO₂ ≥ 150 ppm above outdoor (and stays ≥ 60) | A clear signal, not noise |
| CO₂ sensor healthy (not frozen or jumping) | Garbage in, garbage out |

A result is **accepted** only if:
- the slope is precise: its standard error is within 10% of the slope;
- **both halves of the test fade at the same rate** (within 30%). If they don't, something changed
  mid-test (a door opened), and the test is thrown away.

If the fan timer would switch the fan off mid-test, the edge keeps it on until the test ends (at
most 5 minutes, once per empty spell). The room is empty, so this only flushes stale air. A gas
alarm still freezes the fan as always.

## What VayuMitra does with the result

1. **Reports it:** the Copilot UI shows "Fan delivers 33% of its rated air: needs service".
2. **Raises an event:** `weak_fan` (below 60%) with advice *service the fan* + *open the window*.
3. **Recalibrates itself:** the head count from CO₂ and every forecast now use the **measured**
   fan, so the next promises are honest.
4. **Grounds the AI:** the measured numbers are facts the AI may quote; the AI is told the audit is
   a measurement and may use it to explain why a promise broke.
5. **Stops the AI from guessing:** the policy check refuses "service the fan" unless an audit
   measured the fan as weak. A red-team case checks exactly this.

## The proof: a fault hidden from VayuMitra

`scenarios/clogged_fan.yaml` sets `fan_efficiency: 0.35`. Only the room physics reads that value;
nothing VayuMitra sees contains it. So the scenario tests whether VayuMitra can **discover** a fault
it was never told about. It also breaks the circularity in the Promise Ledger's honest limit: here
the room really does behave differently from what the forecaster assumes.

What happens (simulated minutes):

| Minute | What happens |
|---|---|
| 0–7 | 6 people, window shut, CO₂ climbs past 1,000 ppm → poor ventilation → fan on |
| 7–17 | CO₂ keeps rising. The head count reads about 10 (it assumes a healthy fan). The promise breaks, and the fan isn't helping |
| 17 | The meeting ends, everyone leaves. The fan timer ends, but the fan is held for the audit |
| ~24 | **Air Audit: 1.82 air changes/h measured vs 4.5 assumed → fan at 33%** (hidden truth: 35%) |
| ~29 | Fan off: a second audit measures the room's natural leakage at 0.54/h (true value: 0.5) |

The second audit is a free cross-check: the same method, a different state, close to the truth.
The KPI report lists the hidden value, the measured value and the error, plus the number of false
weak-fan alarms in the other 10 scenarios (target 0).

## Honest limits

- **Silent people look like a weaker fan.** If people sit in total silence, they keep adding CO₂ and
  the decay looks slower. Over a 5-minute test that bend is too small to detect from the curve
  alone, which is why the standard method requires an empty room. We rely on the microphone in
  Round 2. At the finale, the camera's people count (0 faces) is a second check before a test.
- Leakage (0.5 air changes/h, window shut) is an assumption when we compute the fan's share. A fan-off
  audit measures it, and that is shown, but we don't feed it back yet.
- One room volume (30 m³) is assumed. A wrong volume scales the head count, but not the
  air-change rate, which only needs the *shape* of the decay.
