// The fan always runs on a timer. When the timer is about to end and the air is still bad, the same
// order is sent again (node-red/lib/fantimer.js). Found in the Test Lab: the fan stopped at 1,800 ppm.
const test = require('node:test');
const assert = require('node:assert/strict');
const { renewFan } = require('../../node-red/lib/fantimer');
const { createRoomState } = require('../../node-red/lib/roomstate');
const { ruleById } = require('../../node-red/lib/rules');

const ev = (id) => ({ type: id, severity: ruleById(id).severity, advice: ruleById(id).advice });
const STALE = [ev('poor_ventilation')];
const order = { on: true, duration_min: 15, source: 'ai' };
const room = (over = {}) => ({ fanOn: true, fanLocked: false, fanOrder: { ...order, untilS: 1000 }, ...over });

test('still stale just before the timer ends: the same order again', () => {
  assert.equal(renewFan(room(), STALE, 900, false), null, 'too early');
  assert.deepEqual(renewFan(room(), STALE, 945, false), { on: true, duration_min: 15, source: 'timer_renewed' });
  assert.ok(renewFan(room(), [ev('cooking_fumes')], 945, false));
});

test('air is fine again: the timer simply ends', () => {
  assert.equal(renewFan(room(), [], 945, false), null);
  assert.equal(renewFan(room(), [ev('noisy_environment')], 945, false), null);
});

test('never during a gas alarm, a locked fan or a gas alert elsewhere in the building', () => {
  assert.equal(renewFan(room(), [...STALE, ev('lpg_leak')], 945, false), null);
  assert.equal(renewFan(room({ fanLocked: true }), STALE, 945, false), null);
  assert.equal(renewFan(room(), STALE, 945, true), null);
});

test('never when another problem forbids the fan (for example smog outside)', () => {
  assert.equal(renewFan(room(), [...STALE, ev('outdoor_pollution')], 945, false), null);
});

test('a fan somebody switched off is left alone', () => {
  assert.equal(renewFan(room({ fanOn: false }), STALE, 945, false), null);
});

test('a running fan with an unknown timer (Node-RED restarted) is kept on while the air is bad', () => {
  assert.equal(renewFan(room({ fanOrder: null }), STALE, 945, false).duration_min, 15);
  assert.equal(renewFan(room({ fanOrder: null }), [], 945, false), null);
});

test('the room remembers the order and when it ends; "off" and a new story forget it', () => {
  const rs = createRoomState();
  const f = (run, s) => ({ ts: new Date(s * 1000).toISOString(), run_id: run, scenario: 'x', fan_on: true });
  rs.onFeatures(f('a', 1000));
  rs.noteFanCmd(order);
  assert.equal(rs.room().fanOrder.untilS, 1000 + 900);
  assert.equal(rs.room().lastFanCmdS, 1000);
  rs.noteRenewal(order);
  assert.equal(rs.room().lastFanCmdS, 1000, 'renewing is not a new decision');
  rs.noteFanCmd({ on: false });
  assert.equal(rs.room().fanOrder, null);
  rs.noteFanCmd(order);
  rs.onFeatures(f('b', 1100));
  assert.equal(rs.room().fanOrder, null);
});
