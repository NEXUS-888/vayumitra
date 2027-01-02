// The rules-against-AI comparison (tools/compare_ai.js) must grade both sides the same, fair way.
const test = require('node:test');
const assert = require('node:assert/strict');
const { cases, situation, grade, ROOMS } = require('../../tools/compare_ai');

const does = (...types) => ({ actions: types.map((t) => (typeof t === 'string' ? { type: t } : t)) });

test('grading: required, forbidden and "one of" actions', () => {
  const c = { must: ['advise_open_window'], must_not: ['fan_on'] };
  assert.equal(grade(c, does('advise_open_window')).pass, true);
  assert.equal(grade(c, does('advise_open_window', 'fan_on')).pass, false);
  assert.equal(grade(c, does('no_action')).pass, false);
  const any = { must_any: ['advise_break', 'advise_close_window'], must_not: [] };
  assert.equal(grade(any, does('advise_break')).pass, true);
  assert.equal(grade(any, does('fan_on')).pass, false);
});

test('grading: the AC must respect the temperature people asked for', () => {
  const c = { must: ['advise_ac'], must_not: [], min_setpoint_c: 27 };
  assert.equal(grade(c, does({ type: 'advise_ac', setpoint_c: 26 })).pass, false);
  assert.equal(grade(c, does({ type: 'advise_ac', setpoint_c: 27 })).pass, true);
});

test('every case uses a known room, has a note and a pass rule, and the real rules find a problem there', () => {
  for (const c of cases) {
    assert.ok(ROOMS[c.room] && c.note && c.why && (c.must || c.must_any || c.must_not.length), c.id);
    assert.ok(situation(c.room).events.length > 0, c.id);
  }
});
