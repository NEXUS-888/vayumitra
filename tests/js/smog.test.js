// Stale air inside and smog outside: the two simple rules want opposite things ("open the window" and
// "close the window"). Found in a review on 2026-12-30: the advice was to open the window into smog.
const test = require('node:test');
const assert = require('node:assert/strict');
const { stream } = require('./helpers');
const { forecastOptions } = require('../../node-red/lib/forecast');
const { buildContext } = require('../../node-red/lib/context');
const { fallbackDecision } = require('../../node-red/lib/fallback');
const { checkPolicy } = require('../../node-red/lib/policy');

const STALE = { co2_avg1: 1300, co2_slope: 15, rh_slope: 0.5, temp_slope: 0.3, occ_co2: 8, occ_voice: 'present', pm25_avg1: 90 };
const adviceOf = (s, id) => s.engine.active().find((e) => e.type === id).advice;
const forbidden = (s) => new Set(s.engine.active().flatMap((e) => e.advice.forbid));

test('severe smog outside: no window, no fan (it pulls in the same air), but there is still something to do', () => {
  for (const window_open of [true, false]) {
    const s = stream();
    s.feed({ ...STALE, outdoor_pm25: 320, window_open }, 200);
    assert.ok(s.active().includes('stale_and_smog'));
    assert.ok(!s.active().includes('poor_ventilation'), 'its "open the window" would be wrong here');
    for (const bad of ['advise_open_window', 'fan_on']) assert.ok(forbidden(s).has(bad), bad);
    for (const good of ['advise_close_window', 'advise_break']) assert.ok(!forbidden(s).has(good), good);
    assert.ok(adviceOf(s, 'stale_and_smog').actions.includes('advise_break'));
  }
});

test('no outdoor sensor: dirty air with the window open counts as smog outside', () => {
  const s = stream();
  s.feed({ ...STALE, pm25_avg1: 320, window_open: true }, 200);
  assert.ok(s.active().includes('stale_and_smog'));
  assert.ok(forbidden(s).has('advise_open_window'));
});

test('some smog (60 to 120): nothing is forbidden, the AI weighs CO2 against dust', () => {
  const s = stream();
  s.feed({ ...STALE, outdoor_pm25: 90 }, 200);
  assert.ok(s.active().includes('stale_and_smog'));
  assert.equal(forbidden(s).size, 0);
});

test('CO2 above 2,000: breathing comes first, a fan run is allowed again', () => {
  const s = stream();
  s.feed({ ...STALE, co2_avg1: 2100, outdoor_pm25: 320 }, 200);
  assert.ok(!forbidden(s).has('fan_on'));
  assert.ok(adviceOf(s, 'stale_and_smog').actions.includes('fan_on'));
  assert.ok(forbidden(s).has('advise_open_window'));
});

test('a crowded room is not told to open the window into severe smog, even before the air is stale', () => {
  const s = stream();
  s.feed({ ...STALE, co2_avg1: 850, outdoor_pm25: 320 }, 200);
  assert.ok(s.active().includes('crowding'));
  assert.ok(forbidden(s).has('advise_open_window'));
  assert.ok(!adviceOf(s, 'crowding').actions.includes('advise_open_window'));
  assert.ok(adviceOf(s, 'crowding').actions.includes('advise_break'));
});

test('smog that arrives later takes over from stale air, and stale air that comes later takes over from smog', () => {
  const a = stream();
  a.feed(STALE, 200);
  assert.ok(a.active().includes('poor_ventilation'));
  a.feed({ ...STALE, outdoor_pm25: 320 }, 200);
  assert.ok(a.ended().includes('poor_ventilation') && a.active().includes('stale_and_smog'));

  const b = stream();
  b.feed({ window_open: true, pm25_avg1: 180, pm25_slope: 5, co2_avg1: 700, outdoor_pm25: 320 }, 200);
  assert.ok(b.active().includes('outdoor_pollution'));
  b.feed({ ...STALE, window_open: true, pm25_avg1: 180, pm25_slope: 5, outdoor_pm25: 320 }, 200);
  assert.ok(b.ended().includes('outdoor_pollution') && b.active().includes('stale_and_smog'));
});

test('hot, stale and smoggy: the AC is allowed too (it recirculates the room air)', () => {
  const s = stream();
  s.feed({ ...STALE, outdoor_pm25: 320, temp_avg1: 32, heat_index_c: 35 }, 200);
  assert.ok(adviceOf(s, 'stale_and_smog').actions.includes('advise_ac'));
});

test('clean air outside: nothing changes, stale air is still stale air', () => {
  const s = stream();
  s.feed({ ...STALE, pm25_avg1: 20, outdoor_pm25: 25 }, 200);
  assert.ok(s.active().includes('poor_ventilation') && !s.active().includes('stale_and_smog'));
});

test('no dead ends: in every mix of problems at least one action that helps is left', () => {
  for (const co2 of [700, 1100, 1600, 2200]) for (const out of [undefined, 25, 90, 320]) for (const open of [true, false])
    for (const hi of [25, 35]) for (const pm of [20, 150]) {
      const s = stream();
      s.feed({ ...STALE, co2_avg1: co2, outdoor_pm25: out, window_open: open, heat_index_c: hi, temp_avg1: hi - 3, pm25_avg1: pm, pm25_slope: 3 }, 300);
      const events = s.engine.active();
      const wanted = new Set(events.flatMap((e) => e.advice.actions));
      const left = [...wanted].filter((a) => !forbidden(s).has(a));
      const mix = JSON.stringify({ co2, out, open, hi, pm, events: events.map((e) => e.type) });
      if (wanted.size) assert.ok(left.length, `dead end: ${mix}`);
      // and the answer without AI is safe and passes the action check
      const d = fallbackDecision({ events, windowOpen: open });
      const r = checkPolicy(d, { activeEvents: events, fanOn: false, lastFanCmdS: null, nowS: 0 });
      assert.ok(r.approved.length, `the rule-based answer is refused: ${mix} ${r.errors}`);
    }
});

test('the forecast shows both sides: what each option does to CO2 and to PM2.5', () => {
  const f = { co2_avg1: 1300, occ_co2: 8, window_open: false, fan_on: false, pm25_avg1: 60, outdoor_pm25: 320 };
  const { options, pm25 } = forecastOptions(f);
  assert.ok(options.open_window < options.no_change);
  assert.ok(pm25.open_window > 150 && pm25.no_change < 90, JSON.stringify(pm25));
  assert.equal(forecastOptions({ ...f, outdoor_pm25: undefined }).pm25, null, 'no outdoor reading, no dust forecast');
});

test('the AI sees the outdoor air and the dust forecast, and may quote them', () => {
  const events = [{ type: 'stale_and_smog', label: 'x', state: 'active', severity: 'warning', evidence: {}, advice: { actions: [], forbid: [] } }];
  const { context, facts } = buildContext({ events, features: { co2_avg1: 1300, occ_co2: 8, pm25_avg1: 60, outdoor_pm25: 320 } });
  assert.equal(context.now.outdoor_pm25_ugm3, 320);
  assert.ok(context.forecast_10min.pm25_ugm3.open_window > 150);
  assert.ok(facts.some((x) => x.value === 320 && /outdoor/i.test(x.source)));
});
