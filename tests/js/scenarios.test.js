// End-to-end check of the correlation engine on REAL simulator output.
// Fixtures come from `python -m edge.export_streams`: every scenario played through the
// physics model and the edge feature engine. Each scenario must produce its expected events
// (and nothing else, except events the scenario file explicitly allows).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEngine } = require('../../node-red/lib/correlate');

const DIR = path.join(__dirname, 'fixtures');
const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.jsonl')).sort();

function play(file) {
  const lines = fs.readFileSync(path.join(DIR, file), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const expected = lines[0].payload;
  const eng = createEngine();
  const events = [];
  for (const { topic, payload } of lines.slice(1)) {
    const out = topic === 'safety' ? eng.onSafety(payload) : eng.onFeatures(payload);
    events.push(...out.map((m) => m.payload));
  }
  return { expected, events };
}

test('there is a fixture for every scenario', () => {
  const scenarios = fs.readdirSync(path.join(__dirname, '../../scenarios')).filter((f) => f.endsWith('.yaml'));
  assert.equal(files.length, scenarios.length);
});

for (const file of files) {
  test(`scenario ${file.replace('.jsonl', '')} produces its expected events`, () => {
    const { expected, events } = play(file);
    const started = [...new Set(events.filter((e) => e.state === 'started').map((e) => e.type))];
    const allowed = new Set([...(expected.events || []), ...(expected.allowed_events || [])]);
    for (const want of expected.events || []) {
      assert.ok(started.includes(want), `missing ${want}; got [${started}]`);
    }
    for (const got of started) {
      assert.ok(allowed.has(got), `unexpected ${got}; expected [${expected.events}]`);
    }
  });
}
