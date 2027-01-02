# The Promise Ledger

> **VayuMitra keeps its promises, and tells you when it can't.**

## The problem with "AI copilots"

Most AI building assistants work like this: sensors → LLM → advice. Nobody checks whether the
advice worked. Worse, the LLM is often asked to *predict* ("CO₂ will drop in 10 minutes"), and
language models make numbers up.

## Our angle: the physics predicts, the AI explains, reality grades

1. **Forecast every option with physics, not the LLM.** `node-red/lib/forecast.js` solves the
   CO₂ mass balance in closed form for each option (do nothing, fan on, open window, both):

   ```
   C(t) = C_ss + (C_now − C_ss) · e^(−λt)      C_ss = C_out + G/λ
   G = people × 0.3 L/min × 1000 / V  [ppm/min]   λ = air changes per minute
   ```

   Inputs come from the edge: CO₂ now, people estimated from CO₂, window and fan state.
2. **The AI may only quote those numbers.** The forecasts are in the AI's context, and the
   grounding check (`validate.js`) rejects any number not in the context. Gemini chooses and
   explains; it never invents a forecast.
3. **Every executed action becomes a promise** (`ledger.js`): "fan on → CO₂ about 1,180 ppm in
   10 minutes". Window advice becomes a conditional promise ("*if* you open the window → 830").
4. **When it falls due, reality grades it:**

   | Verdict | Meaning |
   |---|---|
   | **kept** | within tolerance (max of 50 ppm or 15% of the promised change) |
   | **broken** | outside tolerance, and the gap is **diagnosed** |
   | **not followed** | nobody followed the advice in time: the window stayed shut, or was open for less than 80% of the 10 minutes. The forecast was not tested, so it counts as neither right nor wrong |

5. **A broken promise is evidence, not a failure to hide.** The gap is converted into "extra
   people equivalent" using the same physics (how much one person adds in t minutes at the
   current ventilation):

   > *"CO₂ is 150 ppm above the forecast: as if about 3 more people than counted are in the room,
   > or ventilation is weaker than assumed."*

   The diagnosis goes into the **next** AI context (`last_promise`), so the next answer starts
   from what actually happened, and the AI is told to say honestly that its last promise failed.
6. **Public scorecard:** the Copilot UI shows open promises with a countdown and every verdict;
   Grafana shows "Promises kept %" and "Promises broken"; the KPI report lists every entry.

## Why this is more than a feature

| Idea | Where it shows up |
|---|---|
| Model-predictive advice (control engineering) instead of prompt engineering | `forecast.js` |
| Falsifiable AI: every action makes a checkable claim | `ledger.js`, UI ledger panel |
| Residuals as information: the model–reality gap reveals what the sensors can't see (more people, a weak fan, a window that is actually shut) | diagnosis text, next AI context |
| Honesty by design: the system reports its own wrong predictions | UI, Grafana, KPI report |

It ties three hooks together: the physics room model (Hook 2), the closed loop (Hook 5) and
verified AI (Hook 6).

## Honest limits

- In Round 2 the room is simulated with the same kind of physics the forecaster uses, so promises
  are kept unless the *story* changes (people arrive, a window opens). That is exactly what we want
  to demonstrate, but forecast accuracy here is an **upper bound**. With real hardware (finale) the
  gaps will be larger, and the diagnoses more useful.
- The ambiguity "more people **or** weaker ventilation" is resolved by the **Air Audit**
  ([AIR_AUDIT.md](AIR_AUDIT.md)), which measures the fan directly once the room empties and
  recalibrates the forecasts. The `clogged_fan` scenario shows the whole loop.
- Only CO₂ (ventilation) actions get promises. AC advice and closing a window against outdoor
  pollution would need an outdoor sensor and a thermal model (roadmap).
- People are estimated from CO₂ itself, so a wrong head count shows up as a broken promise. The
  diagnosis says so explicitly.
