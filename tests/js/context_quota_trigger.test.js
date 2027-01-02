// Context builder (what the AI sees), free-tier quota guard, and when the AI is called.
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildContext } = require('../../node-red/lib/context');
const { createQuota, pacificDay } = require('../../node-red/lib/quota');
const { createTrigger } = require('../../node-red/lib/trigger');
const { calm } = require('./helpers');

// ---------------- context ----------------
const EVENT = {
  type: 'poor_ventilation', label: 'Poor ventilation (stale air)', severity: 'warning', confidence: 'high',
  summary: 'CO2 1,105 ppm and rising 54 ppm/min with the window shut (about 6 people).',
  evidence: { co2_avg1: 1105.3, co2_slope: 54.4, occ_co2: 6, window_open: false },
  reasons: ['CO2 at or above 1,000 ppm', 'CO2 rising'],
  advice: { actions: ['advise_open_window', 'fan_on'], forbid: ['advise_close_window'] },
};
function ctx(overrides = {}) {
  return buildContext({
    features: calm({ co2_avg1: 1105.3, co2_slope: 54.4, occ_co2: 6 }),
    events: [EVENT],
    trigger: { kind: 'event', changes: [{ type: 'poor_ventilation', state: 'started' }] },
    room: { fanOn: false, fanLocked: false, lastHour: { co2_ppm: { min: 640, avg: 820, max: 1105 } } },
    ...overrides,
  });
}

test('context is compact (~300-500 tokens) and lists allowed and forbidden actions', () => {
  const c = ctx();
  assert.ok(c.estTokens < 700, `est tokens ${c.estTokens}`);
  assert.ok(c.context.allowed_actions.includes('fan_on'));
  assert.ok(c.context.forbidden_now.includes('advise_close_window'));
  assert.ok(!c.context.allowed_actions.includes('advise_close_window'));
});

test('fact sheet: every number in the context text has a source', () => {
  const c = ctx();
  const values = new Set(c.facts.map((f) => f.value));
  const nums = [];
  (function walk(v) { if (typeof v === 'number') nums.push(v); else if (v && typeof v === 'object') Object.values(v).forEach(walk); })(c.context);
  assert.ok(nums.length > 20);
  for (const n of nums) assert.ok(values.has(n), `number ${n} missing from fact sheet`);
  assert.ok(c.facts.every((f) => typeof f.source === 'string' && f.source.length > 0));
});

test('context carries the physics forecast and the last promise result', () => {
  const c = ctx({ lastPromise: { action: 'fan_on', status: 'broken', predicted_ppm: 1160, actual_ppm: 1330, diagnosis: 'x' } });
  assert.ok(c.context.forecast_10min.co2_ppm.fan_on > 0);
  assert.equal(c.context.last_promise.status, 'broken');
  assert.ok(c.facts.some((f) => f.value === 1330));
});

test('during a hazard (fan locked) the fan actions are forbidden', () => {
  const c = ctx({ room: { fanOn: false, fanLocked: true, lastHour: {} } });
  assert.ok(c.context.forbidden_now.includes('fan_on'));
  assert.ok(c.context.forbidden_now.includes('fan_off'));
});

// ---------------- quota ----------------
function memoryStore() {
  let saved = null;
  return { load: () => saved, save: (obj) => { saved = JSON.parse(JSON.stringify(obj)); } };
}
const MODELS = [{ name: 'primary', rpm: 5, tpm: 100000, rpd: 100 }, { name: 'backup', rpm: 5, tpm: 100000, rpd: 100 }];

test('RPM: uses at most 50% (2 of 5 per minute), then switches to the backup model', () => {
  let t = Date.UTC(2026, 11, 12, 6, 0, 0);
  const q = createQuota({ models: MODELS, now: () => t, store: memoryStore() });
  for (let i = 0; i < 2; i++) { assert.equal(q.pick(300).model, 'primary'); q.record('primary', 300); }
  assert.equal(q.pick(300).model, 'backup');
  q.record('backup', 300); q.record('backup', 300);
  const none = q.pick(300);
  assert.equal(none.model, null);
  assert.ok(none.waitS > 0 && none.waitS <= 60);
  t += 61_000;
  assert.equal(q.pick(300).model, 'primary', 'window slides');
});

test('TPM: estimate is counted and later corrected with the real token count', () => {
  const t = Date.UTC(2026, 11, 12, 6, 0, 0);
  const q = createQuota({ models: [{ name: 'm', rpm: 100, tpm: 2000, rpd: 100 }], now: () => t, store: memoryStore() });
  q.record('m', 900);                      // limit 2000 x 50% = 1000 tokens/min
  assert.equal(q.pick(200).model, null);
  q.correct('m', 900, 300);                // the real prompt was smaller
  assert.equal(q.pick(200).model, 'm');
});

test('RPD survives a restart and resets at midnight Pacific time', () => {
  const store = memoryStore();
  let t = Date.UTC(2026, 11, 12, 7, 0, 0);            // 23:00 Pacific, Dec 11
  const q1 = createQuota({ models: [{ name: 'm', rpm: 100, tpm: 1e6, rpd: 4 }], now: () => t, store });
  q1.record('m', 10); q1.record('m', 10);             // 2 of 2 (50% of 4)
  const q2 = createQuota({ models: [{ name: 'm', rpm: 100, tpm: 1e6, rpd: 4 }], now: () => t, store });
  assert.equal(q2.pick(10).model, null, 'daily count persisted');
  t += 2 * 3600_000;                                    // 01:00 Pacific, Dec 12
  assert.notEqual(pacificDay(t), pacificDay(t - 2 * 3600_000));
  assert.equal(q2.pick(10).model, 'm', 'new Pacific day');
});

test('HTTP 429: pause that model for retryDelay, learn the limit, lower limits by 20%', () => {
  let t = Date.UTC(2026, 11, 12, 6, 0, 0);
  const store = memoryStore();
  const q = createQuota({ models: MODELS, now: () => t, store });
  const body = { error: { code: 429, status: 'RESOURCE_EXHAUSTED',
    message: 'Quota exceeded for metric: generate_content_free_tier_requests, limit: 20',
    details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '37s' }] } };
  const info = q.on429('primary', body);
  assert.equal(info.retryDelayS, 37);
  assert.equal(q.pick(300).model, 'backup', 'primary paused');
  t += 38_000;
  assert.equal(q.pick(300).model, 'primary');
  assert.equal(q.usage('primary').rpd_limit, 8, 'learned 20/day -> 50% = 10 -> -20% = 8');
  assert.equal(store.load().learned.primary.rpd, 20);
});

test('server error (5xx / timeout): skip that model for 60 s instead of wasting requests on it', () => {
  let t = Date.UTC(2026, 11, 12, 6, 0, 0);
  const q = createQuota({ models: MODELS, now: () => t, store: memoryStore() });
  q.onServerError('primary');
  assert.equal(q.pick(300).model, 'backup', 'primary cooling down');
  t += 61_000;
  assert.equal(q.pick(300).model, 'primary', 'back after the cool-down');
  assert.equal(q.usage('primary').rpd_limit, 50, 'a server error is not a quota problem: limits unchanged');
});

// ---------------- trigger ----------------
test('hazards call the AI immediately; other events wait 10 s to group together', () => {
  const tr = createTrigger();
  assert.ok(tr.onEvent({ type: 'lpg_leak', state: 'started', severity: 'critical' }, 100), 'hazard: now');
  assert.equal(tr.onEvent({ type: 'crowding', state: 'started', severity: 'info' }, 200), null);
  assert.equal(tr.onEvent({ type: 'poor_ventilation', state: 'started', severity: 'warning' }, 205), null);
  const b = tr.onTick(211);
  assert.equal(b.changes.length, 2, 'grouped into one call');
});

test('at most one non-hazard call per 60 s; the latest pending events are kept', () => {
  const tr = createTrigger();
  tr.onEvent({ type: 'crowding', state: 'started', severity: 'info' }, 0);
  assert.ok(tr.onTick(10));
  tr.onEvent({ type: 'noisy_environment', state: 'started', severity: 'info' }, 20);
  assert.equal(tr.onTick(35), null, 'too soon');
  const b = tr.onTick(71);
  assert.equal(b.changes[0].type, 'noisy_environment');
});

test('questions from the UI are answered right away; scenario resets do not trigger calls', () => {
  const tr = createTrigger();
  assert.equal(tr.onQuestion('Why is it stuffy?', 5).kind, 'question');
  assert.equal(tr.onEvent({ type: 'crowding', state: 'ended', reason: 'scenario changed' }, 6), null);
  assert.equal(tr.onTick(100), null);
});

test('only warning-or-worse events call the AI when they END (fewer calls)', () => {
  const tr = createTrigger();
  assert.equal(tr.onEvent({ type: 'crowding', state: 'ended', severity: 'info' }, 0), null);
  assert.equal(tr.onTick(100), null, 'info ending: no call');
  tr.onEvent({ type: 'outdoor_pollution', state: 'ended', severity: 'warning' }, 200);
  assert.ok(tr.onTick(211), 'warning ending: call');
});

test('forecasts appear only when a ventilation event is active; last promise numbers are facts', () => {
  const quiet = buildContext({ features: calm({ co2_avg1: 620, occ_co2: 2 }), events: [], trigger: { kind: 'question' }, room: {} });
  assert.equal(quiet.context.forecast_10min, null);
  const c = ctx({ lastPromise: { action: 'fan_on', status: 'broken', predicted_ppm: 1160, actual_ppm: 1373, error_ppm: 213, extra_people_equiv: 4, diagnosis: 'x' } });
  assert.ok(c.facts.some((f) => f.value === 213));
  assert.ok(c.facts.some((f) => f.value === 4 && /extra people/.test(f.source)));
});

test('context carries the Air Audit result, and its numbers are facts the AI may quote', () => {
  const f = { co2_avg1: 1290, co2_slope: -20, occ_co2: 4, window_open: false, fan_on: false,
    audit_ach_measured: 1.82, audit_ach_assumed: 4.5, audit_fan_pct: 33, audit_precision_pct: 0.9 };
  const weak = { type: 'weak_fan', severity: 'warning', advice: { actions: ['advise_service_fan'], forbid: [] } };
  const { context, facts } = buildContext({ features: f, events: [weak] });
  assert.deepEqual(context.air_audit, { measured_air_changes_per_h: 1.82, assumed_air_changes_per_h: 4.5,
    fan_delivers_pct: 33, precision_pct: 0.9 });
  const src = (v) => (facts.find((x) => x.value === v) || {}).source;
  assert.match(src(33), /fan delivers/);
  assert.match(src(1.82), /measured/);
  assert.ok(context.allowed_actions.includes('advise_service_fan'));
  assert.ok(!buildContext({ features: f, events: [] }).context.allowed_actions.includes('advise_service_fan'), 'not offered when policy.js would refuse it');
});

test('no Air Audit yet: no air_audit block in the context', () => {
  const { context } = buildContext({ features: { co2_avg1: 700, audit_fan_pct: null }, events: [] });
  assert.equal(context.air_audit, null);
});

test('the AI never learns the scenario name or a hidden truth (no rigged discoveries)', () => {
  const { text } = buildContext({ features: { co2_avg1: 1300, scenario: 'clogged_fan', fan_efficiency: 0.35,
    audit_ach_measured: 1.82, audit_ach_assumed: 4.5, audit_fan_pct: 33, audit_precision_pct: 0.9 }, events: [] });
  assert.doesNotMatch(text, /clog|scenario|hidden|efficien|0\.35/i);
});

test('events closed only because the scenario changed do not call the AI (the old story is over)', () => {
  const tr = createTrigger();
  assert.equal(tr.onEvent({ type: 'lpg_leak', state: 'ended', severity: 'critical', reason: 'scenario changed' }, 100), null);
  assert.equal(tr.onTick(200), null, 'and nothing is queued for later');
  tr.onEvent({ type: 'lpg_leak', state: 'ended', severity: 'critical', reason: 'alarm cleared' }, 300);
  assert.ok(tr.onTick(311), 'a real end of a hazard still calls the AI (grouped, after 10 s)');
});

test('a stock photo tells the AI nothing about this room: no head count from it, a real camera counts', () => {
  const f = { co2_avg1: 1290, co2_slope: 20, occ_co2: 4, window_open: false, fan_on: false };
  const build = (source) => buildContext({ features: f, events: [], camera: { people_count: 11, faces_blurred: 11, source } });
  assert.equal(build('stock_photo').context.camera, null);
  assert.ok(!build('stock_photo').facts.some((x) => x.value === 11));
  assert.equal(build('phone').context.camera.people_seen, 11);
});
