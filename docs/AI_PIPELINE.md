# AI pipeline: Gemini with three checks

```
event change / question
   │  trigger.js: hazards now; others grouped for 10 s, max 1 call per 60 s
   ▼
context.js  ── ~350 tokens of JSON + a FACT SHEET (every number with its source); with the fixed
   │           rules a call measures a median 1,108 input tokens (about 2,200 with a photo)
   │           readings, trends, last hour, events + evidence, physics forecast per option,
   │           last promise result, camera count, policy limits, allowed / forbidden actions
   ▼
[replay: recorded real answer]  or  [quota.js ─► Gemini (gemini.js) with blurred photo]
   ▼
validate.js, grounding.js, policy.js:  1 schema   2 grounding   3 action policy
   │  fail ─► one retry with the errors appended ─► still fail ─► fallback.js (rule-based)
   ▼
approved fan command ─► MQTT ─► edge (which still refuses it if locked)
approved ventilation action ─► PROMISE (forecast.js + ledger.js), checked 10 min later
audit record ─► MQTT ─► InfluxDB ─► Grafana + UI
```

All logic is in `node-red/lib/` as plain JavaScript with unit tests; Node-RED function nodes are
one-liners (see `flows.json`). The whole decision step lives in `pipeline.js`, so it can be tested
end to end with a mock Gemini. (The plan's original idea was an `http request` node; one tested
module is easier to verify and read.)

## Model and request

- `GEMINI_MODEL=gemini-3.5-flash`, fallback `gemini-3.5-flash-lite` (separate quota). Both tested
  with the team's free-tier key on 2026-12-12.
- `POST …/models/{model}:generateContent`, key in the `x-goog-api-key` header (never in the URL,
  never logged).
- `responseMimeType: application/json` + `responseSchema`, `temperature 0.2`, `maxOutputTokens 4096`,
  `thinkingConfig.thinkingLevel: "low"` (without it, thinking used up the output budget).
- Image: one 640 px JPEG with faces already blurred on the edge, as `inline_data`.
- 15 s timeout; 429 handling below.

## The prompt

System instruction (full text in `prompt.js`): use only numbers in the context; quote forecasts only
from `forecast_10min`; choose only allowed actions; you cannot control the alarm or the fan lock;
HAZARD only for an active gas hazard; admit a broken promise using its diagnosis; headline ≤ 12
words, explanation ≤ 60 words; JSON only.

## When problems pull in opposite directions, and when people speak up

Fixed rules are enough for one clear problem. They are not enough for these two, so here the AI decides:

- **Conflicts** (`stale_and_smog`): stale air wants the window open, smog wants it shut. The rules only set the limits (with
  very poor outdoor air, 121 µg/m³ PM2.5 or more, window and fan stay off until CO₂ passes 2,000 ppm). The AI gets a CO₂ *and*
  a PM2.5 forecast for each option, weighs them, and says what it gave up.
- **The occupant's note**: people type a wish on the room page ("Exam going on, please keep it quiet"). It is a wish, never an
  order: it cannot change a limit, a check or the alarm. The AI does the part rules cannot: it reads the note and lists the
  actions it rules out (`note_avoid`). From then on code holds everybody to that list, also later answers and the rule-based
  fallback, until the note changes. Above 2,000 ppm CO₂ breathing comes first and the list no longer counts.

What this adds, measured with and without the AI: [results/AI_VS_RULES.md](../results/AI_VS_RULES.md).

## The three checks

1. **Schema** (`validate.js`): JSON object; exactly the six fields; allowed status, action types
   and confidence; headline ≤ 12 words; explanation ≤ 60 words; `fan_on` needs a whole-number
   duration; `advise_ac` needs a setpoint and mode; no extra fields (so no `override_safety`).
2. **Grounding** (`grounding.js`): every number in the headline, explanation and action reasons must
   match a fact-sheet value (exact, or the same number rounded the way the AI wrote it), a photo
   observation, or an action parameter. Names with digits (CO2, PM2.5, PM10, Rs/R0) are ignored.
   The number must also *mean* the same thing: units must fit (a noise value is no CO₂ value), "CO2 is N ppm" must be the
   reading now, "down to N" must be lower than now, number words count too ("six people"), and "the promise was broken" is
   refused when it was not. A stock photo proves nothing about the room, so its head count is no fact.
   Output: a map *number → source*, used by the UI to underline numbers with hover sources.
3. **Action policy** (`policy.js`): fan 5–30 min; AC 22–28 °C; no fan commands while the fan is locked
   or a hazard is active; nothing an active event forbids (e.g. opening the window during outdoor
   pollution, the fan for heat or damp air); "leave the room" only for gas or fire; no "no action" while a problem has a
   fix that nobody has started; one fan command per 5 minutes; HAZARD status if and only
   if a gas hazard is active.

**Red team:** `tests/js/bad_responses.json` holds 31 deliberately bad answers (invented numbers,
invented forecasts, unit-scaled numbers, fan during a leak, `silence_alarm`, `unlock_fan`, 300-word
essays, extra fields, …). Every one must be blocked: `tests/js/adversarial.test.js`.

## Free-tier quota guard (`quota.js`)

Limits are per model, per Google Cloud project: RPM, TPM (input tokens) and RPD (resets at midnight
Pacific). VayuMitra:

- uses at most **50%** of each limit (defaults 5 RPM / 100k TPM / 100 RPD when `.env` gives none);
- counts RPM and TPM in sliding 60 s windows; corrects the token estimate with `usageMetadata`;
- saves the daily count to `/data/quota.json`, so restarts don't reset it;
- switches to the fallback model near a limit; if both are near a limit, makes **no call**
  (hazards get the rule-based answer immediately; questions get "AI is resting, try again in N s");
- on HTTP 429: reads `retryDelay`, pauses that model, learns the limit from the message, and lowers
  its limits by 20% for the day.
- on HTTP 5xx or a timeout (Google overloaded): skips that model for 60 s and uses the other one, so
  requests are not spent on calls that are likely to fail. Limits stay unchanged.

The gas alarm never depends on any of this.

## Modes (`AI_MODE`)

| Mode | What happens |
|---|---|
| `replay` (default) | Answers with the **real recorded Gemini response** for the same moment of the scenario (`recorded/*.json`). Grounding uses the facts recorded then; **policy uses the room state now**, so a replay can never bypass safety. No key needed. |
| `live` | Calls Gemini. |
| `record` | Calls Gemini and saves context, fact sheet, prompt, response, checks and latency. Keys already saved are reused, so a record run can resume. |

Recorded files are written only by real calls. They are never hand-written.

**The AI switch on the pages** (`aiswitch.js`) changes `replay` to `live` and back without a restart. `.env` is the starting
point, also after a restart. Live switched on from a page ends after 60 minutes, so it can't use up the daily quota when
forgotten. It needs a key, never touches a `record` session, and keeps every other rule: `AI_LIVE_ROOMS`, the quota guard, the
three checks, and no live calls while the Test Lab plays faster than 5×. The production broker lets no visitor flip it.

## Fallback (`fallback.js`)

A deterministic answer per event type (e.g. LPG → HAZARD, leave the room; heat → AC cool 26 °C;
outdoor pollution → close the window). It goes through the policy check too, and if its text has a
number the fact sheet can't confirm, it switches to a number-free version.

## Audit

Every decision publishes `vayumitra/room1/ai/audit`: mode, source (gemini / replay / fallback),
model, the three check results, first-try pass, retries, fallback reason, first-try errors, prompt
tokens, Gemini latency, and quota usage. Grafana and the KPI report are built from these.
