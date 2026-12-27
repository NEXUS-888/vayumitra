// Tests for the correlation engine: event lifecycle, confidence, hazards, resets.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngine, engineFor } = require('../../node-red/lib/correlate');
const topics = require('../../node-red/lib/topics');
const { calm, stream } = require('./helpers');

const STALE = { co2_avg1: 1250, co2_slope: 20, rh_slope: 1, temp_slope: 0.5, occ_co2: 4, occ_voice: 'present' };

test('event messages go to the events topic with a complete payload', () => {
  const s = stream();
  const msgs = [];
  for (let i = 0; i < 30; i++) {
    msgs.push(...s.engine.onFeatures(calm({ ts: new Date(Date.UTC(2026, 11, 12, 10, 0, i * 5)).toISOString(), ...STALE })));
  }
  const started = msgs.find((m) => m.payload.type === 'poor_ventilation');
  assert.equal(started.topic, topics.events);
  const e = started.payload;
  assert.equal(e.state, 'started');
  assert.match(e.id, /^poor_ventilation@/);
  for (const key of ['ts', 'severity', 'confidence', 'confidence_score', 'label', 'summary', 'scenario', 'room']) {
    assert.ok(e[key] !== undefined, `missing ${key}`);
  }
  assert.equal(e.evidence.co2_avg1, 1250);
  assert.ok(e.reasons.length >= 3, 'reasons explain why the event started');
  assert.ok(e.summary.includes('1,250'), `summary: ${e.summary}`);
});

test('confidence = share of supporting signals that agree', () => {
  const weak = stream();
  weak.feed({ ...STALE, window_open: true, occ_voice: 'empty', rh_slope: 0, co2_avg1: 1050 }, 130);
  const strong = stream();
  strong.feed({ ...STALE, co2_avg1: 1300 }, 130);
  const conf = (s) => s.events.find((e) => e.type === 'poor_ventilation' && e.state === 'started');
  assert.ok(conf(weak).confidence_score < conf(strong).confidence_score);
  assert.equal(conf(strong).confidence, 'high');
  assert.ok(['low', 'medium'].includes(conf(weak).confidence));
});

test('a severity change sends an "updated" message (which can trigger the AI again)', () => {
  const s = stream();
  s.feed(STALE, 130);
  s.feed({ ...STALE, co2_avg1: 1600 }, 10);
  const upd = s.events.find((e) => e.type === 'poor_ventilation' && e.state === 'updated');
  assert.ok(upd, 'expected an updated message');
  assert.equal(upd.severity, 'high');
});

test('ended message carries the duration', () => {
  const s = stream();
  s.feed(STALE, 300);                       // starts at 120 s (persistence), active until 300 s
  s.feed({ co2_avg1: 850, co2_slope: -10 }, 5);
  const end = s.events.find((e) => e.state === 'ended');
  assert.equal(end.type, 'poor_ventilation');
  assert.ok(end.duration_s >= 175 && end.duration_s <= 195, `duration ${end.duration_s}`);
  assert.equal(end.reason, 'CO2 below 900 ppm');
});

test('the safety alarm starts a hazard immediately, without waiting for features', () => {
  const s = stream();
  s.feed({}, 10);
  const msgs = s.safety({ alarm: true, gas_rs_r0: 0.79, fan_locked: true, latency_ms: 205 });
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].severity, 'critical');
  assert.equal(msgs[0].evidence.alarm_latency_ms, 205);
  assert.equal(msgs[0].evidence.fan_locked, true);
});

test('while a hazard is active, comfort events wait', () => {
  const s = stream();
  s.feed({}, 10);
  s.safety({ alarm: true, gas_rs_r0: 0.7, fan_locked: true });
  s.feed({ heat_index_c: 35, temp_slope: 2, co2_avg1: 600 }, 300);
  assert.deepEqual(s.started(), ['lpg_leak']);
});

test('a new scenario ends every active event and starts fresh', () => {
  const s = stream();
  s.feed(STALE, 130);
  assert.ok(s.active().includes('poor_ventilation'));
  const out = s.feed({ scenario: 'normal_day' }, 5);
  const end = out.find((e) => e.state === 'ended');
  assert.equal(end.type, 'poor_ventilation');
  assert.equal(end.reason, 'scenario changed');
  assert.deepEqual(s.active(), []);
});

test('engineFor keeps one engine per Node-RED flow context', () => {
  const store = {};
  const flow = { get: (k) => store[k], set: (k, v) => { store[k] = v; } };
  const a = engineFor(flow);
  const b = engineFor(flow);
  assert.equal(a, b);
});

test('onMessage routes by topic and ignores junk safely', () => {
  const eng = createEngine();
  assert.deepEqual(eng.onMessage(topics.features, null), []);
  assert.deepEqual(eng.onMessage(topics.features, { ts: 'not a date' }), []);
  assert.deepEqual(eng.onMessage('some/other/topic', {}), []);
  assert.ok(Array.isArray(eng.onMessage(topics.features, calm({ ts: '2026-12-12T10:00:00Z' }))));
});

test('severity has hysteresis too: CO2 wobbling around 1,500 sends ONE update', () => {
  const s = stream();
  s.feed(STALE, 130);
  for (let i = 0; i < 10; i++) {
    s.feed({ ...STALE, co2_avg1: 1505 }, 10);
    s.feed({ ...STALE, co2_avg1: 1490 }, 10);
  }
  const updates = s.events.filter((e) => e.type === 'poor_ventilation' && e.state === 'updated');
  assert.equal(updates.length, 1);
  s.feed({ ...STALE, co2_avg1: 1350 }, 10);          // clearly lower again: back to warning
  assert.equal(s.events.filter((e) => e.state === 'updated').at(-1).severity, 'warning');
});

test('the same scenario played again (new run_id) starts a fresh story: events start again', () => {
  const s = stream();
  const STALE_RUN = (run) => ({ co2_avg1: 1250, co2_slope: 20, rh_slope: 1, temp_slope: 0.5, occ_co2: 4,
    occ_voice: 'present', scenario: 'crowded_meeting', run_id: run });
  s.feed(STALE_RUN('run-1'), 200);
  s.feed(STALE_RUN('run-2'), 200);
  const starts = s.events.filter((e) => e.type === 'poor_ventilation' && e.state === 'started').length;
  assert.equal(starts, 2, 'poor_ventilation must start again in the second run');
});

test('the "new scenario" all-clear from the edge closes old events as a scenario change (no AI call)', () => {
  const s = stream();
  s.safety({ alarm: true, latency_ms: 200 });
  s.feed({ gas_rs_r0: 0.7, gas_avg1: 0.7 }, 10);
  assert.ok(s.started().includes('lpg_leak'));
  s.safety({ alarm: false, fan_locked: false, reason: 'new scenario' });
  const ended = s.events.find((e) => e.type === 'lpg_leak' && e.state === 'ended');
  assert.ok(ended, 'lpg_leak ended');
  assert.equal(ended.reason, 'scenario changed');
});

// ---- real sensors (finale) ----
test('a sensor that stops answering (fault_missing) is a sensor fault, not an air problem', () => {
  const s = stream();
  const out = s.feed({ fault_missing: ['temp'], heat_index_c: 33, temp_slope: 1 }, 300);
  const fault = out.find((e) => e.type === 'sensor_fault');
  assert.ok(fault && fault.state === 'started');
  assert.match(fault.summary, /TEMP sensor not responding/);
  assert.ok(!out.some((e) => e.type === 'heat_discomfort'), 'must not judge heat with a dead sensor');
});

test('a live gas alarm survives a restart of the feature code (new run_id): only the device clears it', () => {
  const s = stream();
  s.feed({ run_id: 'a' }, 10);
  s.safety({ alarm: true, gas_rs_r0: 0.5, latency_ms: 200, fan_locked: true });
  const out = s.feed({ run_id: 'b' }, 5);
  assert.ok(s.engine.active().some((e) => e.type === 'lpg_leak'), 'leak still active after the restart');
  assert.ok(out.some((e) => e.type === 'lpg_leak' && e.state === 'started'));
  s.safety({ alarm: false, gas_rs_r0: 9.8, latency_ms: 200, fan_locked: false });
  assert.ok(!s.engine.active().some((e) => e.type === 'lpg_leak'));
});
