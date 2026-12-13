// The Promise Ledger: VayuMitra keeps its promises, and tells you when it can't.
//
// Every approved ventilation action becomes a promise: "fan on -> CO2 about 1,160 ppm in
// 10 minutes" (number from forecast.js, never from the AI). When the promise falls due we
// compare it with the real reading:
//   kept          within tolerance
//   broken        outside tolerance -> the gap is turned into a diagnosis
//   not_followed  advice the occupants did not follow (window still shut) or fan not running
// The ledger is public (UI + Grafana) and its accuracy is a KPI.
const { ppmPerPerson } = require('./forecast');

const TOLERANCE_MIN_PPM = 50;     // sensor accuracy + noise
const TOLERANCE_FRACTION = 0.15;  // or 15% of the change we promised

const { per } = require('./rooms');
const { DEFAULT_ROOM } = require('./topics');

function createLedger() {
  let open = [];
  let history = [];
  let counter = 0;

  function add(p) {
    counter += 1;
    const promise = {
      id: `promise-${counter}`,
      action: p.action,
      made_s: p.madeS,
      due_s: p.dueS,
      from_ppm: Math.round(p.fromPpm),
      predicted_ppm: Math.round(p.predictedPpm),
      people: p.people,
      ach: p.ach,
      needs_window_open: Boolean(p.needsWindowOpen),
      needs_fan_on: p.action === 'fan_on',
      tolerance_ppm: Math.round(Math.max(TOLERANCE_MIN_PPM, TOLERANCE_FRACTION * Math.abs(p.fromPpm - p.predictedPpm))),
      status: 'open',
    };
    open.push(promise);
    return promise;
  }

  function diagnose(p, actual) {
    const gap = actual - p.predicted_ppm;
    const minutes = (p.due_s - p.made_s) / 60;
    const perPerson = ppmPerPerson(p.ach, minutes);
    const extra = Math.round(Math.abs(gap) / perPerson);
    if (gap > 0) {
      return {
        extra_people_equiv: extra,
        diagnosis: `CO2 is ${Math.round(gap)} ppm above the forecast: as if about ${extra} more people than counted `
          + 'are in the room, or ventilation is weaker than assumed.',
      };
    }
    return {
      extra_people_equiv: -extra,
      diagnosis: `CO2 fell ${Math.round(-gap)} ppm more than forecast: fewer people or more fresh air than assumed.`,
    };
  }

  // Check due promises against the latest features. Returns the promises resolved now.
  function onFeatures(f, nowS) {
    const resolved = [];
    open = open.filter((p) => {
      if (nowS < p.due_s) return true;
      const actual = Math.round(f.co2_avg1);
      const r = { ...p, actual_ppm: actual, error_ppm: Math.abs(actual - p.predicted_ppm), resolved_s: nowS };
      if ((p.needs_window_open && !f.window_open) || (p.needs_fan_on && !f.fan_on)) {
        r.status = 'not_followed';
        r.diagnosis = p.needs_window_open ? 'The window stayed shut, so this advice was not tested.'
          : 'The fan was not running when the promise fell due (switched off or locked).';
      } else if (r.error_ppm <= p.tolerance_ppm) {
        r.status = 'kept';
        r.diagnosis = `Within ${p.tolerance_ppm} ppm of the forecast.`;
      } else {
        r.status = 'broken';
        Object.assign(r, diagnose(p, actual));
      }
      history.push(r);
      resolved.push(r);
      return false;
    });
    return resolved;
  }

  function summary() {
    const count = (s) => history.filter((h) => h.status === s).length;
    const kept = count('kept');
    const broken = count('broken');
    const tested = history.filter((h) => h.status === 'kept' || h.status === 'broken');
    return {
      made: counter,
      open: open.length,
      kept,
      broken,
      not_followed: count('not_followed'),
      accuracy_pct: tested.length ? Math.round((100 * kept) / tested.length) : null,
      mean_abs_error_ppm: tested.length ? Math.round(tested.reduce((a, h) => a + h.error_ppm, 0) / tested.length) : null,
    };
  }

  // New scenario = new story: forget open promises AND past verdicts
  function reset() { open = []; history = []; counter = 0; }
  const last = () => history[history.length - 1] || null;

  return { add, onFeatures, summary, reset, last, open: () => open.slice(), history: () => history.slice() };
}

function ledgerFor(flow, room = DEFAULT_ROOM) {
  return per(flow, room, 'ledger', createLedger);
}

module.exports = { createLedger, ledgerFor };
