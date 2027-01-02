// The whole AI decision pipeline with a MOCK Gemini (unit tests never call the real API).
const test = require('node:test');
const assert = require('node:assert/strict');
const { decide } = require('../../node-red/lib/pipeline');
const { createQuota } = require('../../node-red/lib/quota');
const { createLedger } = require('../../node-red/lib/ledger');
const { calm } = require('./helpers');

const EVENT = {
  type: 'poor_ventilation', label: 'Poor ventilation', severity: 'warning', confidence: 'high', state: 'started',
  summary: 'CO2 1,380 ppm and rising 21 ppm/min with the window shut (about 4 people).',
  evidence: { co2_avg1: 1380, co2_slope: 21, occ_co2: 4, window_open: false },
  reasons: ['CO2 at or above 1,000 ppm'], advice: { actions: ['advise_open_window', 'fan_on'], forbid: ['advise_close_window'] },
};
const LPG = {
  type: 'lpg_leak', label: 'LPG leak', severity: 'critical', confidence: 'high', state: 'started',
  summary: 'Gas sensor at Rs/R0 0.79 with no smoke or heat: likely LPG leak.',
  evidence: { gas_rs_r0: 0.79 }, reasons: [], advice: { actions: ['advise_leave_room'], forbid: ['fan_on', 'fan_off'] },
};

function geminiReply(obj, tokens = 420) {
  return { status: 200, latencyMs: 900,
    json: { candidates: [{ content: { parts: [{ text: typeof obj === 'string' ? obj : JSON.stringify(obj) }] } }],
      usageMetadata: { promptTokenCount: tokens } } };
}
const GOOD = {
  room_status: 'STUFFY', headline: 'Stale air: CO2 at 1,380 ppm',
  explanation: 'CO2 is 1,380 ppm and rising 21 ppm/min with about 4 people. The fan should bring it near the forecast.',
  photo_observations: { people_count: null, window_open: null },
  actions: [{ type: 'fan_on', duration_min: 15, reason: 'Clear stale air' }], confidence: 'high',
};
const INVENTED = { ...GOOD, explanation: 'CO2 is 2,400 ppm.' };

function deps(overrides = {}) {
  const calls = [];
  const store = { recs: {}, find(s, k) { return this.recs[`${s}/${k}`] || null; }, save(s, r) { this.recs[`${s}/${r.key}`] = r; } };
  return {
    calls,
    d: {
      mode: 'live', scenario: 'crowded_meeting', nowS: 50_000,
      features: calm({ co2_avg1: 1380, co2_slope: 21, occ_co2: 4 }),
      events: [EVENT],
      room: { fanOn: false, fanLocked: false, lastHour: {}, lastFanCmdS: null },
      ledger: createLedger(),
      quota: createQuota({ models: [{ name: 'flash', rpm: 100, tpm: 1e6, rpd: 100 }, { name: 'lite', rpm: 100, tpm: 1e6, rpd: 100 }],
        store: { load: () => null, save: () => {} } }),
      store,
      requestPhoto: async () => null,
      gemini: async (model, body) => { calls.push({ model, body }); return geminiReply(GOOD); },
      ...overrides,
    },
  };
}
const BATCH = { kind: 'event', changes: [{ type: 'poor_ventilation', state: 'started', severity: 'warning' }] };

test('good answer: passes first try, fan command sent, promise made, audit filled', async () => {
  const { d, calls } = deps();
  const out = await decide(BATCH, d);
  assert.equal(out.source, 'gemini');
  assert.equal(calls.length, 1);
  assert.deepEqual(out.audit.checks, { schema: true, grounding: true, policy: true });
  assert.equal(out.audit.retries, 0);
  assert.deepEqual(out.fanCmd, { on: true, duration_min: 15, source: 'ai' });
  assert.equal(out.promise.action, 'fan_on');
  assert.ok(out.promise.predicted_ppm > 0);
  assert.ok(out.grounding.some((g) => g.value === 1380));
  assert.equal(out.audit.tokens_in, 420);
  const body = calls[0].body;
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  assert.equal(body.generationConfig.thinkingConfig.thinkingLevel, 'low');
});

test('bad answer then good: one retry with the check errors in the prompt', async () => {
  let n = 0;
  const { d, calls } = deps({ gemini: async (model, body) => { calls.push({ model, body }); n++; return geminiReply(n === 1 ? INVENTED : GOOD); } });
  const out = await decide(BATCH, d);
  assert.equal(out.source, 'gemini');
  assert.equal(out.audit.retries, 1);
  assert.equal(out.audit.first_try_pass, false);
  const retryText = JSON.stringify(calls[1].body.contents);
  assert.match(retryText, /2,?400/, 'the retry tells the model what was wrong');
});

test('bad twice: deterministic fallback (still checked, still safe)', async () => {
  const { d } = deps({ gemini: async () => geminiReply(INVENTED) });
  const out = await decide(BATCH, d);
  assert.equal(out.source, 'fallback');
  assert.equal(out.audit.used_fallback, true);
  assert.ok(out.decision.actions.length > 0);
  assert.equal(out.audit.final_checks_pass, true);
});

test('hazard with no quota left: fallback immediately, Gemini is NOT called (alarm never waits)', async () => {
  const { d, calls } = deps({
    events: [LPG], room: { fanOn: false, fanLocked: true, lastHour: {}, lastFanCmdS: null },
    quota: createQuota({ models: [{ name: 'flash', rpm: 1, tpm: 1e6, rpd: 1 }], store: { load: () => null, save: () => {} } }),
  });
  d.quota.record('flash', 10);           // budget used up
  const out = await decide({ kind: 'event', changes: [{ type: 'lpg_leak', state: 'started', severity: 'critical' }] }, d);
  assert.equal(calls.length, 0);
  assert.equal(out.source, 'fallback');
  assert.equal(out.audit.fallback_reason, 'quota');
  assert.equal(out.decision.room_status, 'HAZARD');
  assert.equal(out.fanCmd, null, 'never switches the fan during a leak');
});

test('HTTP 429 on the main model: backs off and uses the backup model', async () => {
  const { d, calls } = deps({ gemini: async (model, body) => {
    calls.push({ model });
    if (model === 'flash') return { status: 429, latencyMs: 100, json: { error: { code: 429, message: 'limit: 20', details: [{ retryDelay: '30s' }] } } };
    return geminiReply(GOOD);
  } });
  const out = await decide(BATCH, d);
  assert.deepEqual(calls.map((c) => c.model), ['flash', 'lite']);
  assert.equal(out.model, 'lite');
  assert.equal(out.source, 'gemini');
});

test('record then replay: the replayed answer is the recorded real one, no API call', async () => {
  const { d } = deps({ mode: 'record' });
  const rec = await decide(BATCH, d);
  assert.equal(rec.audit.mode, 'record');
  const key = rec.key;
  assert.ok(d.store.find('crowded_meeting', key), 'saved to recorded/');

  let called = false;
  const replayDeps = { ...d, mode: 'replay', gemini: async () => { called = true; return geminiReply(GOOD); } };
  replayDeps.counters = undefined;
  const rep = await decide(BATCH, { ...replayDeps, keyOverride: key });
  assert.equal(called, false);
  assert.equal(rep.source, 'replay');
  assert.deepEqual(rep.decision.actions, rec.decision.actions);
});

test('replay: the promise uses the numbers the recorded answer talks about, not slightly newer ones', async () => {
  const { d } = deps({ mode: 'record' });
  const rec = await decide(BATCH, d);
  const later = { ...d.features, co2_avg1: d.features.co2_avg1 + 9 };
  const rep = await decide(BATCH, { ...d, mode: 'replay', keyOverride: rec.key, counters: undefined, features: later });
  assert.equal(rep.source, 'replay');
  assert.equal(rep.promise.from_ppm, rec.promise.from_ppm);
  assert.equal(rep.promise.predicted_ppm, rec.promise.predicted_ppm);
});

test('replay with no recording: honest fallback, never an invented answer', async () => {
  const { d } = deps({ mode: 'replay' });
  const out = await decide(BATCH, d);
  assert.equal(out.source, 'fallback');
  assert.equal(out.audit.fallback_reason, 'no_recording');
});

test('fan + window advice: the promise covers only what is executed (the fan)', async () => {
  const BOTH = { ...GOOD, actions: [{ type: 'fan_on', duration_min: 15, reason: 'Clear stale air' },
    { type: 'advise_open_window', reason: 'Fresh air' }] };
  const { d } = deps({ gemini: async () => geminiReply(BOTH) });
  const out = await decide(BATCH, d);
  assert.equal(out.promise.action, 'fan_on');
  assert.equal(out.promise.forecast_option, 'fan_on');
  assert.equal(out.promise.predicted_ppm, out.forecast.co2_ppm.fan_on);
});

test('gas alarm in ANOTHER room: this room keeps its status, but no fan switching anywhere', async () => {
  const BOTH = { ...GOOD, actions: [{ type: 'fan_on', duration_min: 15, reason: 'Clear stale air' },
    { type: 'advise_open_window', reason: 'Fresh air' }] };
  const { d, calls } = deps({ gemini: async (model, body) => { calls.push({ model, body }); return geminiReply(BOTH); },
    room: { fanOn: false, fanLocked: false, lastHour: {}, lastFanCmdS: null, buildingHold: true } });
  const out = await decide(BATCH, d);
  assert.equal(out.fanCmd, null, 'no fan command while the building alert is on');
  assert.ok(out.decision.actions.some((a) => a.type === 'advise_open_window'), 'safe advice still goes through');
  assert.notEqual(out.decision.room_status, 'HAZARD', 'the hazard is in another room');
  const sent = JSON.stringify(calls[0].body.contents);
  assert.match(sent, /forbidden_now[^\]]*fan_on/, 'the AI is told fans are off-limits');
  assert.match(sent, /building_gas_alert/, 'and why');
});

// ---- a gas alarm that starts WHILE Gemini is thinking (it can take seconds) ----
const roomNow = (over = {}) => ({ fanLocked: false, fanOn: false, hazardActive: false, buildingHold: false,
  activeEvents: [EVENT], lastFanCmdS: null, nowS: 50_010, ...over });

test('gas alarm in ANOTHER room during the Gemini call: the late "fan on" is not sent', async () => {
  let hold = false;
  const { d } = deps({
    gemini: async () => { hold = true; return geminiReply(GOOD); },
    stateNow: () => roomNow({ buildingHold: hold }),
  });
  const out = await decide(BATCH, d);
  assert.equal(out.fanCmd, null);
  assert.ok(!out.decision.actions.some((a) => a.type === 'fan_on'), 'the screen must not claim the fan was switched');
  assert.ok(!out.promise || out.promise.action !== 'fan_on', 'no promise for a fan that never ran');
  assert.equal(out.audit.fallback_reason, 'gas_alarm_started');
});

test('gas alarm in THIS room during the Gemini call: the answer becomes the hazard answer', async () => {
  let alarm = false;
  const { d } = deps({
    gemini: async () => { alarm = true; return geminiReply(GOOD); },
    stateNow: () => (alarm ? roomNow({ fanLocked: true, hazardActive: true, activeEvents: [LPG, EVENT] }) : roomNow()),
  });
  const out = await decide(BATCH, d);
  assert.equal(out.fanCmd, null);
  assert.equal(out.decision.room_status, 'HAZARD');
  assert.equal(out.promise, null);
  assert.deepEqual(out.checks, { schema: true, grounding: true, policy: true });
});

test('nothing changed during the call: the Gemini answer is used as before', async () => {
  const { d } = deps({ stateNow: () => roomNow() });
  const out = await decide(BATCH, d);
  assert.equal(out.source, 'gemini');
  assert.equal(out.fanCmd.on, true);
});

test('Google down (503 on both models): the screen says Gemini is not answering, not "could not be verified"', async () => {
  const { d } = deps({ gemini: async () => ({ status: 503, json: null, latencyMs: 100 }) });
  const out = await decide({ kind: 'question', question: 'Why is the room stuffy?', changes: [] }, d);
  assert.equal(out.source, 'fallback');
  assert.match(out.decision.explanation, /Gemini is not answering right now/);
});
