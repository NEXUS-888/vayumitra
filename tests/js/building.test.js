// Building-level correlation: looking ACROSS rooms finds things no single room can see.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createBuilding } = require('../../node-red/lib/building');
const { createEngine } = require('../../node-red/lib/correlate');

const T0 = Date.parse('2026-12-12T10:00:00Z');
const at = (s) => new Date(T0 + s * 1000).toISOString();
const ev = (room, type, state, s = 0, severity = 'warning') => ({ room, type, state, severity, ts: at(s), id: `${type}@${room}` });

function setup() {
  const b = createBuilding();
  b.onRoomInfo('room1', { name: 'Classroom' });
  b.onRoomInfo('room2', { name: 'Kitchen' });
  b.onRoomInfo('room3', { name: 'Office' });
  return b;
}
const payloads = (msgs) => msgs.map((m) => m.payload);

test('a gas leak in one room becomes a building alert naming that room', () => {
  const b = setup();
  const out = payloads(b.onRoomEvent(ev('room2', 'lpg_leak', 'started', 10, 'critical')));
  assert.equal(out.length, 1);
  const a = out[0];
  assert.equal(a.type, 'building_gas_alert');
  assert.equal(a.state, 'started');
  assert.equal(a.severity, 'critical');
  assert.deepEqual(a.rooms, ['room2']);
  assert.match(a.summary, /Kitchen/);
  assert.match(a.advice, /1906/);
  assert.equal(b.onRoomEvent(ev('room2', 'lpg_leak', 'started', 10, 'critical')).length, 0, 'no duplicate start');
});

test('the building alert holds fans in EVERY room, and ends when the leak ends', () => {
  const b = setup();
  b.onRoomEvent(ev('room2', 'lpg_leak', 'started', 10, 'critical'));
  for (const r of ['room1', 'room2', 'room3']) assert.equal(b.fanHold(r), true, r);
  const out = payloads(b.onRoomEvent(ev('room2', 'lpg_leak', 'ended', 400, 'critical')));
  assert.equal(out[0].type, 'building_gas_alert');
  assert.equal(out[0].state, 'ended');
  assert.equal(b.fanHold('room1'), false);
});

test('smoke in one room is also a building alert (different advice)', () => {
  const b = setup();
  const [a] = payloads(b.onRoomEvent(ev('room2', 'smoke_fire', 'started', 5, 'critical')));
  assert.equal(a.type, 'building_gas_alert');
  assert.match(a.summary, /smoke/i);
});

test('the same problem in 2+ rooms at once is a shared, building-wide cause', () => {
  const b = setup();
  assert.equal(b.onRoomEvent(ev('room1', 'outdoor_pollution', 'started', 0)).length, 0, 'one room: a room problem');
  const [s] = payloads(b.onRoomEvent(ev('room3', 'outdoor_pollution', 'started', 30)));
  assert.equal(s.type, 'shared_outdoor_pollution');
  assert.equal(s.state, 'started');
  assert.deepEqual(s.rooms, ['room1', 'room3']);
  assert.match(s.summary, /Classroom/);
  assert.match(s.summary, /Office/);
  assert.match(s.advice, /every room/i);
  // a third room joins: the event is updated, not restarted
  const [u] = payloads(b.onRoomEvent(ev('room2', 'outdoor_pollution', 'started', 60)));
  assert.equal(u.state, 'updated');
  assert.equal(u.rooms.length, 3);
  // rooms recover one by one: ends when fewer than 2 rooms are left
  assert.equal(b.onRoomEvent(ev('room1', 'outdoor_pollution', 'ended', 900)).length, 1);   // updated
  const [e] = payloads(b.onRoomEvent(ev('room2', 'outdoor_pollution', 'ended', 950)));
  assert.equal(e.state, 'ended');
});

test('shared causes cover ventilation and heat too; unrelated pairs are not "shared"', () => {
  const b = setup();
  b.onRoomEvent(ev('room1', 'poor_ventilation', 'started', 0));
  const [v] = payloads(b.onRoomEvent(ev('room3', 'poor_ventilation', 'started', 10)));
  assert.equal(v.type, 'shared_poor_ventilation');
  assert.equal(b.onRoomEvent(ev('room2', 'cooking_fumes', 'started', 20)).length, 0, 'cooking is a local cause');
  b.onRoomEvent(ev('room1', 'heat_discomfort', 'started', 30));
  assert.equal(b.onRoomEvent(ev('room2', 'muggy_air', 'started', 40)).length, 0, 'different problems: no shared cause');
});

test('a room leaving its scenario clears its events quietly', () => {
  const b = setup();
  b.onRoomEvent(ev('room2', 'lpg_leak', 'started', 10, 'critical'));
  const out = payloads(b.onRoomEvent({ ...ev('room2', 'lpg_leak', 'ended', 20, 'critical'), reason: 'scenario changed' }));
  assert.equal(out[0].state, 'ended');
  assert.equal(b.fanHold('room1'), false);
});

test('bad input is ignored: unknown rooms ids, building\'s own events, junk', () => {
  const b = setup();
  assert.deepEqual(b.onRoomEvent(null), []);
  assert.deepEqual(b.onRoomEvent({ room: '__proto__', type: 'lpg_leak', state: 'started' }), []);
  assert.deepEqual(b.onRoomEvent({ room: 'building', type: 'building_gas_alert', state: 'started' }), []);
  assert.deepEqual(b.onRoomEvent({ room: 'room1', state: 'started' }), []);
  assert.deepEqual(b.active(), []);
});

test('building messages go to vayumitra/building/events and use room names when known', () => {
  const b = createBuilding();
  const [m] = b.onRoomEvent(ev('flat9', 'lpg_leak', 'started', 0, 'critical'));
  assert.equal(m.topic, 'vayumitra/building/events');
  assert.equal(m.payload.room, 'building');
  assert.match(m.payload.summary, /flat9/, 'falls back to the room id');
});

// End to end on REAL simulator output: two rooms play the outdoor_pollution story at the same
// time; each room's own engine finds outdoor_pollution, and the building finds the shared cause.
test('real streams: smog in two rooms at once is recognised as an outside cause', () => {
  const lines = fs.readFileSync(path.join(__dirname, 'fixtures', 'outdoor_pollution.jsonl'), 'utf8')
    .trim().split('\n').slice(1).map((l) => JSON.parse(l));
  const b = setup();
  const rooms = { room1: createEngine('room1'), room3: createEngine('room3') };
  const building = [];
  for (const { topic, payload } of lines) {
    for (const [room, eng] of Object.entries(rooms)) {
      const p = { ...payload, room };
      const out = topic === 'safety' ? eng.onSafety(p) : eng.onFeatures(p);
      for (const m of out) building.push(...payloads(b.onRoomEvent(m.payload)));
    }
  }
  const started = building.filter((e) => e.state === 'started').map((e) => e.type);
  assert.deepEqual(started, ['shared_outdoor_pollution']);
});

test('real streams: an LPG leak in the kitchen raises exactly one building alert', () => {
  const lines = fs.readFileSync(path.join(__dirname, 'fixtures', 'lpg_leak.jsonl'), 'utf8')
    .trim().split('\n').slice(1).map((l) => JSON.parse(l));
  const b = setup();
  const kitchen = createEngine('room2');
  const building = [];
  for (const { topic, payload } of lines) {
    const p = { ...payload, room: 'room2' };
    const out = topic === 'safety' ? kitchen.onSafety(p) : kitchen.onFeatures(p);
    for (const m of out) building.push(...payloads(b.onRoomEvent(m.payload)));
  }
  assert.deepEqual(building.filter((e) => e.state === 'started').map((e) => e.type), ['building_gas_alert']);
  assert.ok(building.some((e) => e.state === 'ended'), 'alert ends when the leak clears');
});

// A device that stops reporting must not leave stale alerts behind, but a gas alert never just vanishes.
test('silent rooms: comfort events expire after 2 minutes; the other rooms keep theirs', () => {
  const b = setup();
  const T = 1_000_000;
  b.touch('room1', T); b.touch('room3', T);
  b.onRoomEvent(ev('room1', 'outdoor_pollution', 'started', 0));
  b.onRoomEvent(ev('room3', 'outdoor_pollution', 'started', 10));
  assert.equal(b.active().length, 1);
  b.touch('room1', T + 100_000);                               // room1 still talking, room3 silent
  assert.deepEqual(b.expire(T + 110_000), [], 'not yet: under 2 minutes');
  const [e] = payloads(b.expire(T + 130_000));
  assert.equal(e.type, 'shared_outdoor_pollution');
  assert.equal(e.state, 'ended');
  assert.deepEqual(b.active(), []);
});

test('silent rooms: a gas alert stays, says the device went quiet, and clears the note when it is back', () => {
  const b = setup();
  const T = 2_000_000;
  b.touch('room2', T);
  b.onRoomEvent(ev('room2', 'lpg_leak', 'started', 0, 'critical'));
  const [u] = payloads(b.expire(T + 130_000));
  assert.equal(u.type, 'building_gas_alert');
  assert.equal(u.state, 'updated');
  assert.match(u.summary, /stopped reporting/);
  assert.equal(b.fanHold('room1'), true, 'fans stay held');
  const [back] = payloads(b.touch('room2', T + 140_000));
  assert.equal(back.state, 'updated');
  assert.doesNotMatch(back.summary, /stopped reporting/);
});
