// The Promise Ledger: physics forecasts each option; every action becomes a promise
// that is checked when it falls due. A broken promise is turned into a diagnosis.
const test = require('node:test');
const assert = require('node:assert/strict');
const { co2After, achFor, forecastOptions } = require('../../node-red/lib/forecast');
const { createLedger } = require('../../node-red/lib/ledger');
const { calm } = require('./helpers');

test('mass balance: 4 people in a closed 30 m3 room add ~40 ppm in the first minute', () => {
  const c = co2After({ co2: 420, people: 4, ach: 0.5, minutes: 1 });
  assert.ok(Math.abs(c - 460) < 1.5, `got ${c}`);
});

test('mass balance: long run settles at outdoor + generation / ventilation', () => {
  // 6 people, fan on (4.5 ACH): 420 + 60 / 0.075 = 1,220 ppm
  assert.ok(Math.abs(co2After({ co2: 2000, people: 6, ach: 4.5, minutes: 600 }) - 1220) < 1);
});

test('air changes per hour follow window and fan state', () => {
  assert.equal(achFor(false, false), 0.5);
  assert.equal(achFor(true, false), 4);
  assert.equal(achFor(false, true), 4.5);
  assert.equal(achFor(true, true), 8);
});

test('forecast options: every ventilation option beats doing nothing; both together is best', () => {
  const fc = forecastOptions(calm({ co2_avg1: 1300, occ_co2: 6, window_open: false, fan_on: false }));
  const o = fc.options;
  assert.equal(fc.horizon_min, 10);
  assert.ok(o.fan_on < o.no_change && o.open_window < o.no_change);
  assert.ok(o.fan_and_window < o.fan_on && o.fan_and_window < o.open_window);
  for (const v of Object.values(o)) assert.equal(v % 10, 0, 'rounded to 10 ppm (no false precision)');
});

const T0 = 1000;
function promiseFanOn(ledger, predicted = 1160) {
  return ledger.add({ action: 'fan_on', madeS: T0, dueS: T0 + 600, fromPpm: 1100, predictedPpm: predicted, people: 6, ach: 4.5 });
}

test('a promise is kept when reality lands within tolerance', () => {
  const l = createLedger();
  promiseFanOn(l);
  assert.deepEqual(l.onFeatures(calm({ co2_avg1: 1170, fan_on: true }), T0 + 300), [], 'not due yet');
  const [r] = l.onFeatures(calm({ co2_avg1: 1185, fan_on: true }), T0 + 600);
  assert.equal(r.status, 'kept');
  assert.equal(r.error_ppm, 25);
});

test('a broken promise is diagnosed: CO2 above forecast = more people than counted', () => {
  const l = createLedger();
  promiseFanOn(l);
  const [r] = l.onFeatures(calm({ co2_avg1: 1330, fan_on: true }), T0 + 600);
  assert.equal(r.status, 'broken');
  assert.equal(r.error_ppm, 170);
  assert.match(r.diagnosis, /more people than counted|weaker/);
  assert.ok(r.extra_people_equiv >= 1);
});

test('window advice that nobody followed is "not followed", not a broken promise', () => {
  const l = createLedger();
  l.add({ action: 'advise_open_window', madeS: T0, dueS: T0 + 600, fromPpm: 1400, predictedPpm: 900,
    people: 6, ach: 4, needsWindowOpen: true });
  const [r] = l.onFeatures(calm({ co2_avg1: 1500, window_open: false }), T0 + 600);
  assert.equal(r.status, 'not_followed');
});

test('a window opened late did not test the advice: no verdict, and no blame on "more people"', () => {
  const windowOpensAfter = (openedS) => {
    const l = createLedger();
    l.add({ action: 'advise_open_window', madeS: T0, dueS: T0 + 600, fromPpm: 1400, predictedPpm: 900,
      people: 6, ach: 4, needsWindowOpen: true });
    for (let t = 60; t < 600; t += 60) l.onFeatures(calm({ co2_avg1: 1500, window_open: t > openedS }), T0 + t);
    return l.onFeatures(calm({ co2_avg1: 1500, window_open: true }), T0 + 600)[0];
  };
  const late = windowOpensAfter(240);
  assert.equal(late.status, 'not_followed');
  assert.match(late.diagnosis, /open for only 6 of the 10 min/);
  assert.doesNotMatch(late.diagnosis, /people/);
  assert.equal(windowOpensAfter(60).status, 'broken', 'opened after a minute: a fair test, so a wrong forecast still counts');
});

test('ledger summary reports accuracy over kept + broken only', () => {
  const l = createLedger();
  promiseFanOn(l); l.onFeatures(calm({ co2_avg1: 1170, fan_on: true }), T0 + 600);   // kept
  promiseFanOn(l); l.onFeatures(calm({ co2_avg1: 1400, fan_on: true }), T0 + 600);   // broken
  l.add({ action: 'advise_open_window', madeS: T0, dueS: T0 + 600, fromPpm: 1400, predictedPpm: 900, people: 6, ach: 4, needsWindowOpen: true });
  l.onFeatures(calm({ co2_avg1: 1500, window_open: false }), T0 + 600);              // not followed
  const s = l.summary();
  assert.equal(s.made, 3);
  assert.equal(s.kept, 1);
  assert.equal(s.broken, 1);
  assert.equal(s.not_followed, 1);
  assert.equal(s.accuracy_pct, 50);
});

test('a new scenario starts a clean ledger (no promise from the previous story leaks in)', () => {
  const l = createLedger();
  promiseFanOn(l);
  l.onFeatures(calm({ co2_avg1: 1400, fan_on: true }), T0 + 600);
  assert.ok(l.last());
  l.reset();
  assert.equal(l.last(), null);
  assert.equal(l.summary().made, 0);
});

test('Air Audit recalibrates the forecast: a measured weak fan gives an honest, higher promise', () => {
  const base = { co2_avg1: 1150, occ_co2: 6, window_open: false, fan_on: false };
  const rated = forecastOptions(base).options.fan_on;
  const measured = forecastOptions({ ...base, fan_ach: 1.4 }).options.fan_on;   // fan at 35%
  assert.ok(measured > rated + 100, `rated ${rated}, measured ${measured}`);
  assert.equal(achFor(false, true, 1.4), 1.9);
});

test('room state: a new run of the same scenario counts as a new scenario', () => {
  const { createRoomState } = require('../../node-red/lib/roomstate');
  const rs = createRoomState();
  const f = (run, t) => calm({ scenario: 'clogged_fan', run_id: run, ts: new Date(t).toISOString() });
  rs.onFeatures(f('run-1', 1000));
  assert.equal(rs.onFeatures(f('run-1', 6000)), false);
  assert.equal(rs.onFeatures(f('run-2', 11000)), true);
});
