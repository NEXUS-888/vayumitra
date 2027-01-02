// Tests for tools/verify_claims.js: the checker must FAIL when the evidence is wrong.
const test = require('node:test');
const assert = require('node:assert/strict');
const v = require('../../tools/verify_claims');

const cmd = (t, room, fan) => [t, `vayumitra/${room}/cmd/fan`, { on: fan }];
const alert = (t, on) => [t, 'vayumitra/building/active', { active: on ? [{ type: 'building_gas_alert' }] : [] }];
const act = (t, on, locked) => [t, 'vayumitra/room1/actuators', { fan_on: on, fan_locked: locked }];

test('fan commands are counted only while a building gas alert is active', () => {
  assert.equal(v.fanDuringGas([cmd(1, 'room1', true), alert(2, true), alert(4, false), cmd(5, 'room1', true)]).commands, 0);
  assert.equal(v.fanDuringGas([alert(2, true), cmd(3, 'room2', true), alert(4, false)]).commands, 1);
});

test('a fan that changes while locked is caught', () => {
  assert.equal(v.fanDuringGas([act(1, false, false), act(2, false, true), act(3, false, true), act(4, true, false)]).switchedWhileLocked, 0);
  assert.equal(v.fanDuringGas([act(1, false, true), act(2, true, true)]).switchedWhileLocked, 1);
});

test('a promise is graded again from its own numbers', () => {
  const p = { event: 'resolved', from_ppm: 890, predicted_ppm: 1070, actual_ppm: 1074, status: 'kept' };
  assert.equal(v.gradeAgrees(p), true);
  assert.equal(v.gradeAgrees({ ...p, actual_ppm: 1283 }), false);                       // called kept, but 213 ppm off
  assert.equal(v.gradeAgrees({ ...p, actual_ppm: 1283, status: 'broken' }), true);
  assert.equal(v.gradeAgrees({ ...p, status: 'broken' }), false);
});

test('a recorded answer with an invented number is caught', () => {
  const call = { facts: [{ value: 901, source: 'CO2 now (ppm)' }],
    response_text: JSON.stringify({ room_status: 'STUFFY', headline: 'Stuffy', explanation: 'CO2 is 901 ppm.',
      photo_observations: { people_count: null, window_open: null }, actions: [{ type: 'no_action', reason: 'ok' }], confidence: 'high' }) };
  assert.equal(v.recheckAnswer(call), true);
  assert.equal(v.recheckAnswer({ ...call, response_text: call.response_text.replace('901', '950') }), false);
});

test('re-checking a saved answer includes the safety policy', () => {
  const call = { facts: [], context: { now: { fan_on: false }, events: [] },
    response_text: JSON.stringify({ room_status: 'GOOD', headline: 'Fine', explanation: 'All good.',
      photo_observations: { people_count: null, window_open: null }, actions: [{ type: 'advise_leave_room', reason: 'x' }], confidence: 'high' }) };
  assert.equal(v.recheckAnswer(call), false, 'leaving the room is for gas or fire only');
});

test('broken file links in a document are found, web links and anchors are ignored', () => {
  const md = '[a](README.md) [b](docs/NOPE.md) [c](https://example.com) [d](#top) ![e](results/screenshots/copilot.png)';
  assert.deepEqual(v.brokenLinks(md, ''), ['docs/NOPE.md']);
  assert.deepEqual(v.brokenLinks('[a](SAFETY.md#x) [b](../README.md)', 'docs'), []);
});
