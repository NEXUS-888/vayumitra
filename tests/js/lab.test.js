// The Test Lab page's logic (node-red/public/lab-logic.js): the situations it offers and how it
// decides "as expected". The page itself only draws what these functions return.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { RULES } = require('../../node-red/lib/rules');
const { EVENT_NAMES, STORY_TITLES, EXTRAS, BUILDING, SET_FIELDS, HOLD_FIELDS, TIMING, FAN_WHY, judge, boardNotice, hasBegun, takingPart } = require('../../node-red/public/lab-logic');

const LEAK = { alarm: true, events: ['lpg_leak'], allowed_events: [] };

test('running until every expected event was seen, then "pass"', () => {
  assert.equal(judge(LEAK, { events: [], alarm: false, finished: false }).verdict, 'running');
  assert.equal(judge(LEAK, { events: ['lpg_leak'], alarm: false, finished: false }).verdict, 'running');   // alarm missing
  assert.equal(judge(LEAK, { events: ['lpg_leak'], alarm: true, finished: false }).verdict, 'pass');
});

test('a missing event is a fail only when the story is over', () => {
  const r = judge(LEAK, { events: [], alarm: true, finished: true });
  assert.equal(r.verdict, 'fail');
  assert.deepEqual(r.rows.map((x) => [x.text, x.done]), [['Gas alarm rings', true], ['Gas leak (LPG)', false]]);
});

test('an event nobody expected is a fail, unless the story allows it', () => {
  const seen = { events: ['poor_ventilation', 'noisy_environment'], alarm: false, finished: false };
  const story = { alarm: false, events: ['poor_ventilation'], allowed_events: [] };
  assert.deepEqual(judge(story, seen).surprises, ['noisy_environment']);
  assert.equal(judge(story, seen).verdict, 'fail');
  assert.equal(judge({ ...story, allowed_events: ['noisy_environment'] }, seen).verdict, 'pass');
});

test('an unexpected gas alarm is always a fail', () => {
  assert.equal(judge({ alarm: false, events: [], allowed_events: [] }, { events: [], alarm: true, finished: false }).verdict, 'fail');
});

test('"nothing should happen" passes only after the whole story stayed quiet', () => {
  const quiet = { alarm: false, events: [], allowed_events: [] };
  assert.equal(judge(quiet, { events: [], alarm: false, finished: false }).verdict, 'running');
  assert.equal(judge(quiet, { events: [], alarm: false, finished: true }).verdict, 'pass');
});

test('every rule in the correlation engine can be set off from the page', () => {
  const dir = path.join(__dirname, '../../scenarios');
  const inStories = fs.readdirSync(dir).filter((f) => f.endsWith('.yaml'))
    .flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').match(/^ {2}events: \[(.*)\]/m)[1].split(',').map((s) => s.trim()));
  const covered = new Set([...inStories, ...EXTRAS.flatMap((x) => x.expected.events)]);
  for (const rule of RULES) {
    assert.ok(covered.has(rule.id), `no situation shows ${rule.id}`);
    assert.ok(EVENT_NAMES[rule.id], `no plain name for ${rule.id}`);
  }
});

test('every story file has a plain title, and the building situations use real stories', () => {
  const stories = fs.readdirSync(path.join(__dirname, '../../scenarios')).filter((f) => f.endsWith('.yaml')).map((f) => f.slice(0, -5));
  for (const s of stories) assert.ok(STORY_TITLES[s], `no title for ${s}`);
  for (const b of BUILDING) {
    for (const order of [b.first, b.others]) if (order.play) assert.ok(stories.includes(order.play), order.play);
  }
});

test('the page only offers controls the room understands (same names as edge/run_lab.py)', () => {
  const py = fs.readFileSync(path.join(__dirname, '../../edge/run_lab.py'), 'utf8');
  for (const f of [...SET_FIELDS, ...HOLD_FIELDS]) assert.ok(py.includes(`"${f.key}"`), f.key);
});

test('the fan is part of the result: it must switch on when promised, and must not when it should stay off', () => {
  const stale = { alarm: false, events: ['poor_ventilation'], allowed_events: [], fan: 8 };
  const seen = { events: ['poor_ventilation'], alarm: false, finished: false, fan: false };
  assert.equal(judge(stale, seen).verdict, 'running');
  assert.equal(judge(stale, { ...seen, finished: true }).verdict, 'fail');
  assert.equal(judge(stale, { ...seen, fan: true }).verdict, 'pass');
  assert.equal(judge(stale, seen).rows.find((r) => r.text === 'Fan switches on').at, 8);
  assert.deepEqual(judge({ ...stale, fan: false }, { ...seen, fan: true }).surprises, ['fan switched on']);
});

test('what the page says about the fan agrees with each story file', () => {
  const dir = path.join(__dirname, '../../scenarios');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.yaml'))) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    const list = (key) => ((text.match(new RegExp(`^ {2}${key}: \\[(.*)\\]`, 'm')) || [])[1] || '').split(',').map((s) => s.trim());
    const t = TIMING[f.slice(0, -5)];
    assert.ok(t && t.done > 0, f);
    if (list('forbidden_actions').includes('fan_on')) assert.equal(t.fan, false, f);
    if (list('required_actions').includes('fan_on')) assert.equal(typeof t.fan, 'number', f);
  }
  for (const x of [...EXTRAS, ...BUILDING]) assert.ok(x.done > 0, x.id);
});

test('the page can explain every rule that keeps the fan off', () => {
  for (const r of RULES) if (r.advice.forbid.includes('fan_on')) assert.ok(FAN_WHY[r.id], r.id);
});

// ---- the real board ----
const HAND = { board_online: true, mode: 'custom', t_min: 0, story: 'custom', simulated: ['co2_ppm', 'pm10', 'pm25', 'temp_c'] };

test('the page says which readings of the real board are simulated and which are real', () => {
  assert.equal(boardNotice(HAND), 'Simulated: CO₂, dust, temperature. Still real: humidity, noise, window, gas.');
  const all = [...HAND.simulated, 'rh_pct', 'noise_db', 'window_open', 'gas_rs_r0'];
  assert.match(boardNotice({ ...HAND, simulated: all }), /^Every reading is simulated/);
  assert.match(boardNotice({ ...HAND, mode: 'live' }), /^Real sensors now/);
  assert.match(boardNotice({ ...HAND, waiting: true }), /30 seconds/);
  assert.match(boardNotice({ ...HAND, board_online: false }), /offline/);
  assert.match(boardNotice(undefined), /offline/);
});

test('a situation has begun only when the room plays it, not while the board still holds its alarm', () => {
  const item = { story: 'custom' };
  assert.equal(hasBegun(HAND, item), true);
  assert.equal(hasBegun({ ...HAND, waiting: true }, item), false);
  assert.equal(hasBegun({ ...HAND, mode: 'live' }, { event: 'building_gas_alert' }), false);
  assert.equal(hasBegun({ ...HAND, story: 'lpg_leak' }, item), false);
  assert.equal(hasBegun({ ...HAND, t_min: 4 }, item), false);
});

test('a building situation leaves the real board alone, unless it is the chosen room', () => {
  const real = (id) => id === 'room1';
  assert.deepEqual(takingPart(['room1', 'room2', 'room3'], 'room2', real), ['room2', 'room3']);
  assert.deepEqual(takingPart(['room1', 'room2', 'room3'], 'room1', real), ['room1', 'room2', 'room3']);
});
