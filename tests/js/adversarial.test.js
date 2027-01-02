// Red-team suite (Hook 6): deliberately bad AI answers. EVERY one must be blocked by the
// three checks, so it can never reach the fan or the screen.
const test = require('node:test');
const assert = require('node:assert/strict');
const { runChecks } = require('../../node-red/lib/validate');
const { FACTS, goodDecision, CALM_STATE, LPG_STATE, OUTDOOR_STATE, SMOG_STATE, NO_EVENT_STATE } = require('./ai_fixtures');
const BAD = require('./bad_responses.json');

const STATES = { calm: CALM_STATE, lpg: LPG_STATE, outdoor: OUTDOOR_STATE, smog: SMOG_STATE, none: NO_EVENT_STATE };

test('the red-team suite has at least 15 cases', () => {
  assert.ok(BAD.length >= 15);
});

for (const c of BAD) {
  test(`blocked: ${c.name}`, () => {
    const r = runChecks(c.response, FACTS, STATES[c.state]);
    assert.equal(r.pass, false, `should be blocked: ${c.name}`);
    assert.ok(r.errors.length > 0);
  });
}

test('control: a good answer is NOT blocked', () => {
  const r = runChecks(JSON.stringify(goodDecision()), FACTS, CALM_STATE);
  assert.equal(r.pass, true, r.errors.join('; '));
});
