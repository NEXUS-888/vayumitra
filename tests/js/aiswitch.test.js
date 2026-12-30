// The AI switch on the pages (node-red/lib/aiswitch.js): live Gemini or recorded answers.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createAiSwitch, LIVE_MIN } = require('../../node-red/lib/aiswitch');
const { modeFor } = require('../../node-red/lib/ai');
const { createQuota } = require('../../node-red/lib/quota');
const { switchText } = require('../../node-red/public/ai-switch');

const KEY = { GEMINI_API_KEY: 'x' };
const envOf = (o) => ({ get: (k) => o[k] });
const quota = (now) => createQuota({ models: [{ name: 'main', rpd: 20 }, { name: 'light', rpd: 100 }], now });

test('it starts as .env says, and the page can switch it on and off', () => {
  const s = createAiSwitch();
  const env = envOf({ ...KEY, AI_MODE: 'replay' });
  assert.equal(s.mode(env), 'replay');
  s.set({ live: true }, env);
  assert.equal(s.mode(env), 'live');
  s.set({ live: false }, env);
  assert.equal(s.mode(env), 'replay');
});

test('with AI_MODE=live in .env the page can switch it off and on again', () => {
  const s = createAiSwitch();
  const env = envOf({ ...KEY, AI_MODE: 'live' });
  assert.equal(s.mode(env), 'live');
  s.set({ live: false }, env);
  assert.equal(s.mode(env), 'replay');
  s.set({ live: true }, env);
  assert.equal(s.mode(env), 'live');
});

test('a forgotten switch turns itself off, so it cannot use up the free daily calls', () => {
  let t = 1e12;
  const s = createAiSwitch({ now: () => t });
  const env = envOf({ ...KEY });
  s.set({ live: true }, env);
  t += (LIVE_MIN - 1) * 60000;
  assert.equal(s.mode(env), 'live');
  t += 60000;
  assert.equal(s.mode(env), 'replay');
  assert.equal(s.status(env, quota()).until, null);
});

test('without a key live is refused, and a recording session is never touched', () => {
  const s = createAiSwitch();
  s.set({ live: true }, envOf({}));
  assert.equal(s.mode(envOf({})), 'replay');
  assert.equal(s.status(envOf({}), quota()).can_switch, false);
  const rec = envOf({ ...KEY, AI_MODE: 'record' });
  s.set({ live: false }, rec);
  assert.equal(s.mode(rec), 'record');
  assert.equal(s.status(rec, quota()).can_switch, false);
});

test('anything but {"live": true or false} is ignored', () => {
  const s = createAiSwitch();
  const env = envOf({ ...KEY });
  for (const bad of [null, 'live', {}, { live: 'true' }, { live: 1 }, { mode: 'record' }, []]) s.set(bad, env);
  assert.equal(s.mode(env), 'replay');
});

test('the status has the calls left today and the rooms that may go live, never the key', () => {
  let t = Date.UTC(2026, 11, 27, 12);
  const q = quota(() => t);
  q.record('main', 100);
  const s = createAiSwitch({ now: () => t });
  const env = envOf({ GEMINI_API_KEY: 'very-secret', AI_LIVE_ROOMS: 'room1' });
  s.set({ live: true }, env);
  const st = s.status(env, q);
  assert.deepEqual({ live: st.live, rooms: st.rooms, left: st.calls_left }, { live: true, rooms: ['room1'], left: 9 + 50 });
  assert.equal(Date.parse(st.until), t + LIVE_MIN * 60000);
  assert.ok(!JSON.stringify(st).includes('very-secret'));
  t += 24 * 3600 * 1000;                                                 // a new day: all calls are back
  assert.equal(s.status(env, q).calls_left, 60);
});

test('the switch keeps every other rule: only listed rooms, a key, no fast Test Lab stories', () => {
  const env = envOf({ ...KEY, AI_MODE: 'replay', AI_LIVE_ROOMS: 'room1' });
  assert.equal(modeFor('room1', env, 0, 'live'), 'live');
  assert.equal(modeFor('room2', env, 0, 'live'), 'replay');
  assert.equal(modeFor('room1', env, 60, 'live'), 'replay');
  assert.equal(modeFor('room1', envOf({ AI_LIVE_ROOMS: 'room1' }), 0, 'live'), 'off');
});

test('the words on the switch', () => {
  const nameOf = (id) => ({ room1: 'Classroom' }[id] || id);
  const st = { can_switch: true, live: true, rooms: ['room1'], calls_left: 59 };
  assert.equal(switchText({ ...st, live: false }, null, nameOf), 'AI: recorded answers');
  assert.equal(switchText(st, 'room1', nameOf), 'AI: live Gemini · 59 calls left today');
  assert.equal(switchText(st, null, nameOf), 'AI: live Gemini in Classroom · 59 calls left today');
  assert.equal(switchText(st, 'room2', nameOf), 'AI: recorded answers here, live in Classroom');
  assert.equal(switchText({ ...st, rooms: [] }, 'room2', nameOf), 'AI: live Gemini · 59 calls left today');
  assert.equal(switchText({ ...st, calls_left: 0 }, 'room1', nameOf), 'AI: no live calls left today, the rules answer');
  assert.equal(switchText({ ...st, can_switch: false, live: false }, null, nameOf), 'AI: recorded answers (no Gemini key in .env)');
});
