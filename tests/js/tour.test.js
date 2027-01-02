// The guided tour (web-demo/tour.js) must only say things that are true in the recording.
const test = require('node:test');
const assert = require('node:assert/strict');
const { STORIES, stepUrl } = require('../../web-demo/tour');
const { messagesBefore } = require('../../web-demo/demo-player');
const stream = require('../../web-demo/stream.json');

const step = (story, n) => STORIES[story].steps[n - 1];
// The newest message of one topic at the moment a step stops the recording
const at = (s, topic) => stream.messages.filter((m) => m[1] === topic && m[0] <= s.hold).at(-1)[2];
const seen = (s, room) => messagesBefore(stream, s.hold).filter((m) => m[1].startsWith(`vayumitra/${room}/`));

test('every step has a page, a highlight, words and a sensible time', () => {
  for (const [name, story] of Object.entries(STORIES)) {
    story.steps.forEach((s, i) => {
      assert.ok(s.page && s.show && s.title && s.text, `${name} ${i + 1}`);
      if (s.page !== 'fool.html') assert.ok(s.from <= s.hold && s.hold < stream.meta.duration_ms && s.hold - s.from <= 6000);
    });
  }
  assert.equal(stepUrl('gas', 2), 'room.html?room=room2&tour=gas&step=2');
  assert.equal(stepUrl('gas', 1), 'index.html?tour=gas&step=1');
});

test('gas story: the alert is on, the kitchen fan is locked, the classroom is warned', () => {
  for (const n of [1, 2, 3]) assert.ok(at(step('gas', n), 'vayumitra/building/active').active.some((b) => b.type === 'building_gas_alert'));
  assert.equal(at(step('gas', 2), 'vayumitra/room2/actuators').fan_locked, true);
  assert.equal(at(step('gas', 1), 'vayumitra/room2/safety').alarm, true);
});

test('trust story: a real saved Gemini answer that passed all three checks', () => {
  const d = at(step('trust', 1), 'vayumitra/room1/ai/decision');
  assert.equal(d.source, 'replay');
  assert.deepEqual(d.checks, { schema: true, grounding: true, policy: true });
  assert.ok(d.grounding.length > 0);
});

test('mistake story: promise made, promise broken, weak fan measured at 33%', () => {
  const ledger = (n) => seen(step('mistake', n), 'room1').filter((m) => m[1].endsWith('/ledger')).map((m) => m[2]);
  assert.ok(ledger(1).some((p) => p.action === 'fan_on' && p.status === 'open'));
  assert.ok(ledger(2).some((p) => p.action === 'fan_on' && p.status === 'broken' && p.diagnosis));
  assert.equal(at(step('mistake', 3), 'vayumitra/room1/features').audit_fan_pct, 33);
});

test('jumping into a story brings its promises and events along, after the story name', () => {
  const list = messagesBefore(stream, 506000).filter((m) => m[1].startsWith('vayumitra/room1/'));
  assert.ok(list[0][1].endsWith('/scenario'));
  assert.ok(list.filter((m) => m[1].endsWith('/ledger')).every((m) => m[2].scenario === 'clogged_fan'));
});

test('listen story: the note is there, and the AI asks for the window, never the fan', () => {
  const s = step('listen', 2);
  const note = seen(step('listen', 1), 'room1').filter((m) => m[1].endsWith('/ask') && m[2].note).at(-1);
  assert.match(note[2].note, /exam/i);
  const d = at(s, 'vayumitra/room1/ai/decision');
  assert.equal(d.source, 'replay');
  assert.deepEqual(d.note_avoid, ['fan_on']);
  assert.deepEqual(d.decision.actions.map((a) => a.type), ['advise_open_window']);
  assert.equal(at(s, 'vayumitra/room1/actuators').fan_on, false);
});

test('trust story: the text and the promise next to it show the same forecast', () => {
  const d = at(step('trust', 1), 'vayumitra/room1/ai/decision');
  const promise = seen(step('trust', 1), 'room1').filter((m) => m[1].endsWith('/ledger') && m[2].event === 'made').at(-1)[2];
  for (const ppm of [promise.from_ppm, promise.predicted_ppm]) assert.ok(d.decision.explanation.replace(/,/g, '').includes(String(ppm)), `${ppm} ppm`);
});
