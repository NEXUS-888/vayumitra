// The AI decision pipeline (BUILD_PLAN 4.6), one call per trigger:
//
//   context + fact sheet -> [replay | quota guard -> Gemini] -> 3 checks -> (1 retry) -> fallback
//   -> approved fan command -> PROMISE (physics forecast) -> audit record
//
// Pure logic: Gemini, the camera, the clock and storage come in through `d`, so unit tests
// run with a mock Gemini and never touch the real API.
const { buildContext } = require('./context');
const { buildRequest, userText, isStock } = require('./prompt');
const { runChecks, checkSchema, checkGrounding } = require('./validate');
const { checkPolicy } = require('./policy');
const { fallbackDecision, numberFree } = require('./fallback');
const { extractText, promptTokens } = require('./gemini');
const { THRESHOLDS: T } = require('./rules');
const { achFor, HORIZON_MIN } = require('./forecast');

const CAMERA_EVENTS = ['poor_ventilation', 'crowding', 'heat_discomfort', 'occupancy_mismatch'];
const SYSTEM_TOKENS = 450;      // rough size of the system prompt
const PHOTO_TOKENS = 1300;      // one 640 px JPEG (measured: ~1,290 prompt tokens)

const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
const RANK = { critical: 4, high: 3, warning: 2, info: 1 };

function primaryChange(batch) {
  return [...(batch.changes || [])].sort((a, b) => (RANK[b.severity] || 0) - (RANK[a.severity] || 0))[0] || { type: 'none', state: 'none' };
}

// Stable name for this moment of the scenario, so replay finds the recorded answer.
function makeKey(batch, counters) {
  // A question keeps the same key however often it is asked (replay finds its recorded answer)
  if (batch.kind === 'question') return `ask|${slug(batch.question)}|1`;
  if (batch.kind === 'note') return `note|${slug(batch.note) || 'removed'}|1`;
  const base = `${primaryChange(batch).type}|${primaryChange(batch).state}`;
  counters[base] = (counters[base] || 0) + 1;
  return `${base}|${counters[base]}`;
}

function needsPhoto(batch) {
  return batch.kind === 'question'
    || (batch.changes || []).some((c) => c.state === 'started' && CAMERA_EVENTS.includes(c.type));
}

// Ask the quota guard for a model, call it, back off on 429 and try the other model once.
async function callWithQuota(d, body, est) {
  const tried = [];
  let lastReason = 'quota';
  let waitS = null;
  for (let i = 0; i < 2; i++) {
    const pick = d.quota.pick(est, tried);
    if (!pick.model) { waitS = pick.waitS; break; }
    tried.push(pick.model);
    d.quota.record(pick.model, est);
    const reply = await d.gemini(pick.model, body);
    if (reply.status === 429) { d.quota.on429(pick.model, reply.json); lastReason = 'rate_limited'; continue; }
    if (reply.status !== 200) {
      lastReason = reply.error || `http_${reply.status}`;
      if (reply.status === 0 || reply.status >= 500) d.quota.onServerError(pick.model);   // cool down, try the other model
      continue;
    }
    const tokens = promptTokens(reply.json);
    d.quota.correct(pick.model, est, tokens);
    return { ok: true, text: extractText(reply.json), model: pick.model, tokens, latencyMs: reply.latencyMs };
  }
  return { ok: false, reason: lastReason, waitS };
}

async function decide(batch, d) {
  const started = Date.now();
  const counters = d.counters || {};
  const key = d.keyOverride || makeKey(batch, counters);
  let events = d.events || [];
  const room = d.room || {};
  let hazardActive = events.some((e) => e.severity === 'critical');
  const state = { fanLocked: Boolean(room.fanLocked), fanOn: Boolean(room.fanOn), windowOpen: (d.features || {}).window_open, hazardActive,
    buildingHold: Boolean(room.buildingHold), activeEvents: events,
    lastFanCmdS: room.lastFanCmdS ?? null, nowS: d.nowS, question: batch.kind === 'question', note: d.note || null,
    breatheFirst: (d.features || {}).co2_avg1 >= T.co2BreatheFirst };
  state.noteAvoid = state.breatheFirst || hazardActive ? [] : d.noteAvoid || [];
  const ctx = buildContext({ features: d.features, events, trigger: batch, room,
    lastPromise: d.ledger ? d.ledger.last() : null, camera: d.camera || null, question: batch.question, note: d.note, noteAvoid: state.noteAvoid, lang: d.lang || 'en' });

  let result = null;
  let source = 'fallback';
  let model = null;
  let fallbackReason = null;
  let waitS = null;
  let tokensIn = null;
  let geminiMs = null;
  const attempts = [];

  const recorded = (d.mode === 'replay' || d.mode === 'record') && d.store ? d.store.find(d.scenario, key) : null;
  if (recorded) {
    // A real answer recorded earlier. Grounding uses the facts it was given then; the POLICY uses
    // the room's state NOW, so a replay can never bypass safety.
    const checked = runChecks(recorded.response_text, recorded.facts, state);
    model = recorded.model;
    geminiMs = recorded.gemini_latency_ms ?? null;
    tokensIn = recorded.tokens_in ?? null;
    if (checked.pass) { result = checked; source = 'replay'; } else fallbackReason = recorded.used_fallback ? 'recorded_fallback' : 'replay_failed_checks_now';
  } else if (d.mode === 'replay') {
    fallbackReason = 'no_recording';
  } else if (d.mode === 'live' || d.mode === 'record') {
    const photo = needsPhoto(batch) && d.requestPhoto ? await d.requestPhoto() : null;
    if (isStock(photo)) ctx.facts.push({ value: null, source: 'photo: stock' });
    let retryErrors = null;
    for (let attempt = 0; attempt < 2 && !result; attempt++) {
      const body = buildRequest({ contextText: ctx.text, photo, retryErrors });
      const est = ctx.estTokens + SYSTEM_TOKENS + (photo ? PHOTO_TOKENS : 0);
      const reply = await callWithQuota(d, body, est);
      if (!reply.ok) { fallbackReason = reply.reason; waitS = reply.waitS; break; }
      model = reply.model;
      tokensIn = reply.tokens;
      geminiMs = (geminiMs || 0) + (reply.latencyMs || 0);
      const checked = runChecks(reply.text, ctx.facts, state);
      attempts.push({ model, text: reply.text, errors: checked.errors, checks: checked.checks });
      if (checked.pass) { result = checked; source = 'gemini'; } else retryErrors = checked.errors;
    }
    if (!result && !fallbackReason) fallbackReason = 'failed_checks';
    if (d.mode === 'record' && attempts.length && d.store) {
      const last = attempts[attempts.length - 1];
      d.store.save(d.scenario, {
        key, scenario: d.scenario, recorded_at: new Date().toISOString(), model,
        trigger: batch, context: ctx.context, facts: ctx.facts, prompt_text: userText(ctx.text, null),
        response_text: last.text, checks: last.checks, attempts: attempts.length,
        first_try_errors: attempts[0].errors, used_fallback: !result,
        photo_sent: Boolean(photo), tokens_in: tokensIn, gemini_latency_ms: geminiMs,
      });
    }
  } else {
    fallbackReason = 'ai_off';
  }

  // Gemini can take seconds. If a gas alarm started meanwhile (here or in another room), this answer
  // is about a room that no longer exists: drop it and answer from the rules, with the state as it is NOW.
  const now = d.stateNow ? d.stateNow() : null;
  const gas = (s) => s.fanLocked || s.hazardActive || s.buildingHold;
  if (now && gas(now) && !gas(state)) {
    Object.assign(state, now);
    events = now.activeEvents;
    hazardActive = now.hazardActive;
    result = null;
    source = 'fallback';
    fallbackReason = 'gas_alarm_started';
  }

  // ---- final decision ----
  let decision; let grounding; let approved; let checks;
  if (result) {
    decision = result.value; grounding = result.map; approved = result.approved; checks = result.checks;
  } else {
    decision = fallbackDecision({ batch, events, reason: fallbackReason, waitS, windowOpen: (d.features || {}).window_open, fanOn: state.fanOn, avoid: state.noteAvoid });
    let pol = checkPolicy(decision, state);
    if (!pol.approved.length) {
      decision.actions = [{ type: 'no_action', reason: 'No safe device action right now' }];
      pol = checkPolicy(decision, state);
    } else decision.actions = pol.approved;
    let g = checkGrounding(decision, ctx.facts);
    if (!g.ok) { decision = numberFree(decision); g = checkGrounding(decision, ctx.facts); }
    approved = pol.approved; grounding = g.map;
    checks = { schema: checkSchema(decision).ok, grounding: g.ok, policy: pol.ok };
  }

  // ---- fan command (the edge still refuses it if the fan is locked) ----
  const fanAct = approved.find((a) => a.type === 'fan_on' || a.type === 'fan_off');
  const by = source === 'fallback' ? 'fallback' : 'ai';
  const fanCmd = !fanAct ? null : fanAct.type === 'fan_on'
    ? { on: true, duration_min: fanAct.duration_min, source: by } : { on: false, source: by };

  // ---- promise: physics forecast for the chosen ventilation action ----
  let promise = null;
  // A replayed answer quotes the forecast it was given then. Use that one for the promise too, or the
  // text and the promise next to it would show slightly different numbers.
  const said = source === 'replay' && recorded.context && recorded.context.forecast_10min ? recorded.context : ctx.context;
  const fc = said.forecast_10min;
  const f = d.features || {};
  const fanOn = approved.some((a) => a.type === 'fan_on');
  const windowAdvice = approved.some((a) => a.type === 'advise_open_window') && !f.window_open;
  if (fc && d.ledger && (fanOn || windowAdvice) && !hazardActive) {
    // The promise covers what is EXECUTED: the fan if we switch it on, otherwise the window advice.
    const action = fanOn ? 'fan_on' : 'open_window';
    const predicted = fc.co2_ppm[action];
    const p = d.ledger.add({
      action: fanOn ? 'fan_on' : 'advise_open_window', madeS: d.nowS, dueS: d.nowS + HORIZON_MIN * 60,
      fromPpm: said.now.co2_ppm, predictedPpm: predicted, people: fc.assumes_people,
      ach: fanOn ? achFor(Boolean(f.window_open), true, f.fan_ach) : achFor(true, Boolean(room.fanOn), f.fan_ach),
      needsWindowOpen: !fanOn,
    });
    promise = { ...p, forecast_option: action };
  }

  const finalPass = checks.schema && checks.grounding && checks.policy;
  const audit = {
    key, mode: d.mode, source, model,
    checks,
    final_checks_pass: finalPass,
    first_try_pass: source === 'replay' ? (recorded.attempts || 1) === 1 : attempts.length > 0 && attempts[0].errors.length === 0,
    retries: source === 'replay' ? Math.max(0, (recorded.attempts || 1) - 1) : Math.max(0, attempts.length - 1),
    used_fallback: source === 'fallback',
    fallback_reason: source === 'fallback' ? fallbackReason : null,
    first_try_errors: source === 'replay' ? (recorded.first_try_errors || []).slice(0, 5) : (attempts[0] ? attempts[0].errors.slice(0, 5) : []),
    retry_errors: attempts[1] ? attempts[1].errors.slice(0, 5) : [],
    blocked_unsafe: attempts.reduce((n, a) => n + (a.checks.policy ? 0 : 1), 0),
    tokens_in: tokensIn,
    est_tokens: ctx.estTokens,
    gemini_latency_ms: geminiMs,
    latency_ms: Date.now() - started,
    photo_used: needsPhoto(batch) && (d.mode === 'live' || d.mode === 'record'),
    quota: d.quota && model && source === 'gemini' ? d.quota.usage(model) : null,   // replay uses no quota
  };

  return { key, decision, grounding, checks, source, model, fanCmd, promise, audit, forecast: fc, context: ctx.context };
}

module.exports = { decide, makeKey, needsPhoto, primaryChange, CAMERA_EVENTS };
