// Many rooms, one Node-RED: every room keeps its own state, and messages carry the right room.
const test = require('node:test');
const assert = require('node:assert/strict');
const topics = require('../../node-red/lib/topics');
const { engineFor } = require('../../node-red/lib/correlate');
const { stateFor } = require('../../node-red/lib/roomstate');
const { triggerFor } = require('../../node-red/lib/trigger');
const { ledgerFor } = require('../../node-red/lib/ledger');
const { slot, MAX_ROOMS } = require('../../node-red/lib/rooms');
const { calm } = require('./helpers');

// Node-RED's flow context, minimal: get/set by key.
function fakeFlow() {
  const store = {};
  return { get: (k) => store[k], set: (k, v) => { store[k] = v; } };
}

test('topics: one set per room, and the room can be read back from a topic', () => {
  const t = topics.forRoom('kitchen');
  assert.equal(t.features, 'vayumitra/kitchen/features');
  assert.equal(t.aiDecision, 'vayumitra/kitchen/ai/decision');
  assert.equal(topics.roomOf('vayumitra/kitchen/ai/decision'), 'kitchen');
  assert.equal(topics.kindOf('vayumitra/kitchen/ai/decision'), 'ai/decision');
  assert.equal(topics.roomOf('other/kitchen/features'), null);
  // the default export still describes room1 (single-room code and tests keep working)
  assert.equal(topics.features, 'vayumitra/room1/features');
});

test('room ids: short, plain names only (no wildcards, no prototype keys)', () => {
  for (const ok of ['room1', 'kitchen', 'flat-2b', 'lab_3']) assert.ok(topics.isRoomId(ok), ok);
  for (const bad of ['', '+', '#', 'a/b', '__proto__', 'constructor', 'x'.repeat(40), 'building', null, 42]) {
    assert.equal(topics.isRoomId(bad), false, String(bad));
  }
});

test('each room has its own correlation engine, room state, trigger and ledger', () => {
  const flow = fakeFlow();
  assert.notEqual(engineFor(flow, 'room1'), engineFor(flow, 'room2'));
  assert.equal(engineFor(flow, 'room1'), engineFor(flow, 'room1'));
  assert.notEqual(stateFor(flow, 'room1'), stateFor(flow, 'room2'));
  assert.notEqual(triggerFor(flow, 'room1'), triggerFor(flow, 'room2'));
  assert.notEqual(ledgerFor(flow, 'room1'), ledgerFor(flow, 'room2'));
});

test('an event in one room never leaks into another room', () => {
  const flow = fakeFlow();
  const kitchen = engineFor(flow, 'kitchen');
  const office = engineFor(flow, 'office');
  let t = Date.parse('2026-12-12T10:00:00Z');
  const tick = () => new Date((t += 5000)).toISOString();
  let out = [];
  for (let i = 0; i < 40; i++) {
    out = out.concat(kitchen.onFeatures(calm({ ts: tick(), room: 'kitchen', co2_avg1: 1400, co2_slope: 20, occ_co2: 4 })));
    office.onFeatures(calm({ ts: tick(), room: 'office' }));
  }
  const started = out.filter((m) => m.payload.state === 'started');
  assert.ok(started.some((m) => m.payload.type === 'poor_ventilation'));
  for (const m of started) {
    assert.equal(m.topic, 'vayumitra/kitchen/events');
    assert.equal(m.payload.room, 'kitchen');
  }
  assert.deepEqual(office.active(), []);
});

test('the engine routes MQTT messages by topic kind, for any room', () => {
  const eng = engineFor(fakeFlow(), 'lab');
  const out = eng.onMessage('vayumitra/lab/safety', { ts: '2026-12-12T10:00:00Z', alarm: true, fan_locked: true, latency_ms: 200 });
  assert.ok(out.some((m) => m.payload.type === 'lpg_leak' && m.topic === 'vayumitra/lab/events'));
});

test('invalid room ids get no state, and the number of rooms is capped', () => {
  const flow = fakeFlow();
  assert.equal(slot(flow, '__proto__'), null);
  assert.equal(slot(flow, 'a/b'), null);
  for (let i = 0; i < MAX_ROOMS; i++) assert.ok(slot(flow, `r${i}`));
  assert.equal(slot(flow, 'one-too-many'), null);
  assert.ok(slot(flow, 'r0'), 'existing rooms still work after the cap');
});

test('AI batches remember which room they are for', () => {
  const trig = triggerFor(fakeFlow(), 'kitchen');
  const b = trig.onEvent({ type: 'lpg_leak', state: 'started', severity: 'critical', id: 'x' }, 100);
  assert.equal(b.room, 'kitchen');
  assert.equal(trig.onQuestion('hello', 100).room, 'kitchen');
});

// ---- finale: a real ESP32 room next to simulated rooms ----
const { modeFor } = require('../../node-red/lib/ai');
const envOf = (o) => ({ get: (k) => o[k] });

test('AI_LIVE_ROOMS: only the listed rooms call Gemini, the others replay (saves the daily quota)', () => {
  const env = envOf({ AI_MODE: 'live', GEMINI_API_KEY: 'x', AI_LIVE_ROOMS: 'room1, lab' });
  assert.strictEqual(modeFor('room1', env), 'live');
  assert.strictEqual(modeFor('lab', env), 'live');
  assert.strictEqual(modeFor('room2', env), 'replay');
});

test('without AI_LIVE_ROOMS every room uses AI_MODE; live without a key is off', () => {
  assert.strictEqual(modeFor('room2', envOf({ AI_MODE: 'live', GEMINI_API_KEY: 'x' })), 'live');
  assert.strictEqual(modeFor('room1', envOf({ AI_MODE: 'live' })), 'off');
  assert.strictEqual(modeFor('room1', envOf({})), 'replay');
});

test('the Test Lab on the real room: no live Gemini calls while time runs fast', () => {
  const env = envOf({ AI_MODE: 'live', GEMINI_API_KEY: 'x', AI_LIVE_ROOMS: 'room1' });
  assert.strictEqual(modeFor('room1', env, 60), 'replay');
  assert.strictEqual(modeFor('room1', env, 20), 'replay');
  assert.strictEqual(modeFor('room1', env, 5), 'live');
  assert.strictEqual(modeFor('room1', env, undefined), 'live');
});
