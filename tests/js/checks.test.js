// The 3 checks every AI answer must pass (BUILD_PLAN 4.6): schema, grounding, action policy.
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseResponse, checkSchema, checkGrounding, extractNumbers } = require('../../node-red/lib/validate');
const { checkPolicy } = require('../../node-red/lib/policy');
const { FACTS, goodDecision, CALM_STATE, LPG_STATE, NO_EVENT_STATE } = require('./ai_fixtures');

test('a good decision passes all three checks', () => {
  const d = goodDecision();
  assert.deepEqual(checkSchema(d).errors, []);
  assert.deepEqual(checkGrounding(d, FACTS).errors, []);
  assert.deepEqual(checkPolicy(d, CALM_STATE).errors, []);
});

test('parseResponse accepts plain JSON and JSON in code fences, rejects junk', () => {
  assert.ok(parseResponse('{"a":1}').ok);
  assert.ok(parseResponse('```json\n{"a":1}\n```').ok);
  assert.ok(!parseResponse('Sure! Here is my answer').ok);
  assert.ok(!parseResponse('').ok);
});

test('number extraction handles commas, decimals, %, units and ignores names like PM2.5 and CO2', () => {
  const nums = extractNumbers('CO2 is 1,380 ppm, PM2.5 is 45 ug/m3, 26.4°C and 62% humidity; PM10 fine').map((n) => n.value);
  assert.deepEqual(nums, [1380, 45, 26.4, 62]);
});

test('when two facts share a value, the unit written after the number picks the source', () => {
  // Real case from kpi.json: room volume is 30 m3 and the fan duration is 30 min
  const facts = [{ value: 30, source: 'room > volume m3' }, { value: 30, source: 'policy > fan on minutes > 1' },
    { value: 10, source: 'people (CO2 estimate)' }, { value: 10, source: 'forecast horizon (min)' },
    { value: 1086, source: 'CO2 now (ppm)' }];
  const d = goodDecision({ headline: 'Stale air', explanation: 'CO2 is 1086 ppm. Turning on the fan for 30 min will help in 10 min.',
    actions: [{ type: 'fan_on', duration_min: 30, reason: 'Run the fan for 30 minutes' }] });
  const g = checkGrounding(d, facts);
  assert.ok(g.ok, g.errors.join('; '));
  for (const m of g.map.filter((x) => x.value === 30)) assert.equal(m.source, 'action: fan_on duration (min)', m.where);
  assert.equal(g.map.find((x) => x.value === 10).source, 'forecast horizon (min)');
});

test('grounding returns a map from each number to its source (for the hover UI)', () => {
  const g = checkGrounding(goodDecision({ explanation: 'CO2 is 1,380 ppm; run the fan for 15 minutes.' }), FACTS);
  const co2 = g.map.find((m) => m.value === 1380);
  assert.equal(co2.source, 'CO2 now (ppm)');
  const dur = g.map.find((m) => m.value === 15);
  assert.equal(dur.source, 'action: fan_on duration (min)');
});

test('grounding allows the same rounding (26.4 written as 26) but not invented numbers', () => {
  assert.ok(checkGrounding(goodDecision({ explanation: 'It is 26 C inside.' }), FACTS).ok);
  assert.ok(!checkGrounding(goodDecision({ explanation: 'It is 29 C inside.' }), FACTS).ok);
});

test('policy: fan duration 5-30 min, AC setpoint 22-28 C', () => {
  assert.ok(!checkPolicy(goodDecision({ actions: [{ type: 'fan_on', duration_min: 3, reason: 'x' }] }), CALM_STATE).ok);
  assert.ok(checkPolicy(goodDecision({ actions: [{ type: 'fan_on', duration_min: 30, reason: 'x' }] }), CALM_STATE).ok);
  const ac = (sp) => goodDecision({ room_status: 'UNCOMFORTABLE', actions: [{ type: 'advise_ac', setpoint_c: sp, mode: 'cool', reason: 'x' }] });
  const HEAT = { ...NO_EVENT_STATE, activeEvents: [{ type: 'heat_discomfort', advice: { actions: ['advise_ac'], forbid: ['fan_on'] } }] };
  assert.ok(checkPolicy(ac(24), HEAT).ok);
  assert.ok(!checkPolicy(ac(18), HEAT).ok);
});

test('policy: no fan commands while the fan is locked or a hazard is active', () => {
  const d = goodDecision({ room_status: 'HAZARD', actions: [{ type: 'fan_off', reason: 'x' }] });
  const r = checkPolicy(d, LPG_STATE);
  assert.ok(!r.ok);
  assert.ok(r.errors.some((e) => /locked|hazard/i.test(e)));
});

test('policy: HAZARD status only with an active hazard, and always during one', () => {
  assert.ok(!checkPolicy(goodDecision({ room_status: 'HAZARD' }), CALM_STATE).ok);
  const leave = { type: 'advise_leave_room', reason: 'Gas leak' };
  assert.ok(!checkPolicy(goodDecision({ room_status: 'STUFFY', actions: [leave] }), LPG_STATE).ok);
  assert.ok(checkPolicy(goodDecision({ room_status: 'HAZARD', actions: [leave] }), LPG_STATE).ok);
});

test('policy: a fan command within 5 minutes of the last one is refused (unless it is a no-op)', () => {
  const recent = { ...CALM_STATE, lastFanCmdS: CALM_STATE.nowS - 120, fanOn: false };
  assert.ok(!checkPolicy(goodDecision(), recent).ok);
  const alreadyOn = { ...recent, fanOn: true };
  const r = checkPolicy(goodDecision(), alreadyOn);
  assert.ok(r.ok, 'fan already on: fan_on is a harmless no-op');
  assert.ok(!r.approved.some((a) => a.type === 'fan_on'), 'no command is sent for a no-op');
});

test('grounding prefers an exact source over a rounded one', () => {
  const facts = [{ value: 9.9, source: 'gas sensor' }, { value: 10, source: 'forecast horizon (min)' }];
  const g = checkGrounding(goodDecision({ headline: 'Fresh air soon', explanation: 'In 10 minutes it improves.', actions: [{ type: 'no_action', reason: 'ok' }] }), facts);
  assert.equal(g.map[0].source, 'forecast horizon (min)');
});

test('unit spellings with digits are not numbers: ugm3, ug/m3, µg/m³, m3', () => {
  for (const unit of ['ugm3', 'ug/m3', 'µg/m³', 'ug / m3', 'm3']) {
    assert.deepEqual(extractNumbers(`PM2.5 is 184 ${unit} now`).map((n) => n.value), [184], unit);
  }
});

test('policy: fan and AC need an active event that calls for them (no "fan on" on a normal day)', () => {
  const fan = goodDecision({ room_status: 'GOOD', actions: [{ type: 'fan_on', duration_min: 10, reason: 'x' }] });
  assert.ok(!checkPolicy(fan, NO_EVENT_STATE).ok);
  assert.ok(checkPolicy(goodDecision(), CALM_STATE).ok, 'poor ventilation calls for the fan');
  const ac = goodDecision({ room_status: 'GOOD', actions: [{ type: 'advise_ac', setpoint_c: 24, mode: 'cool', reason: 'x' }] });
  assert.ok(!checkPolicy(ac, NO_EVENT_STATE).ok);
});

test('policy: "service the fan" only after an Air Audit measured it weak (no blaming the fan on a guess)', () => {
  const svc = goodDecision({ actions: [{ type: 'advise_service_fan', reason: 'Fan seems weak' }] });
  assert.ok(!checkPolicy(svc, CALM_STATE).ok, 'poor ventilation alone does not prove the fan is weak');
  const WEAK = { ...CALM_STATE, activeEvents: [...CALM_STATE.activeEvents,
    { type: 'weak_fan', advice: { actions: ['advise_service_fan', 'advise_open_window'], forbid: [] } }] };
  assert.ok(checkPolicy(svc, WEAK).ok);
});

// ---- Fallback answers ----
const { fallbackDecision } = require('../../node-red/lib/fallback');

test('fallback answers about the event that triggered the call, not just the first severe one', () => {
  const events = [
    { type: 'poor_ventilation', severity: 'warning', summary: 'Stale air.', confidence: 'high' },
    { type: 'weak_fan', severity: 'warning', summary: 'Fan at 33%.', confidence: 'high' },
  ];
  const d = fallbackDecision({ batch: { kind: 'event', changes: [{ type: 'weak_fan', state: 'started' }] }, events });
  assert.match(d.headline, /fan needs service/i);
  assert.ok(d.actions.some((a) => a.type === 'advise_service_fan'));
});

test('fallback: a gas hazard always wins, whatever triggered the call', () => {
  const events = [
    { type: 'weak_fan', severity: 'warning', summary: 'Fan at 33%.' },
    { type: 'lpg_leak', severity: 'critical', summary: 'Gas.' },
  ];
  const d = fallbackDecision({ batch: { kind: 'event', changes: [{ type: 'weak_fan', state: 'started' }] }, events });
  assert.equal(d.room_status, 'HAZARD');
});

test('policy: building gas alert refuses fan commands but not advice, with a clear reason', () => {
  const { checkPolicy } = require('../../node-red/lib/policy');
  const decision = { room_status: 'STUFFY', actions: [{ type: 'fan_on', duration_min: 10, reason: 'x' },
    { type: 'advise_open_window', reason: 'y' }] };
  const ev = { type: 'poor_ventilation', advice: { actions: ['fan_on', 'advise_open_window'], forbid: [] } };
  const res = checkPolicy(decision, { fanLocked: false, fanOn: false, hazardActive: false, buildingHold: true,
    activeEvents: [ev], lastFanCmdS: null, nowS: 0 });
  assert.equal(res.ok, false);
  assert.deepEqual(res.approved.map((a) => a.type), ['advise_open_window']);
  assert.match(res.errors.join(' '), /another room/);
});
