// The Promise Ledger: VayuMitra keeps its promises, and tells you when it can't.
//
// Every approved ventilation action becomes a promise: "fan on -> CO2 about 1,160 ppm in
// 10 minutes" (number from forecast.js, never from the AI). When the promise falls due we
// compare it with the real reading:
//   kept          within tolerance
//   broken        outside tolerance -> the gap is turned into a diagnosis
//   not_followed  advice nobody followed in time (window shut, or opened late) or fan not running
// The ledger is public (UI + Grafana) and its accuracy is a KPI.
const { ppmPerPerson } = require('./forecast');

const TOLERANCE_MIN_PPM = 50;     // sensor accuracy + noise
const TOLERANCE_FRACTION = 0.15;  // or 15% of the change we promised
const MIN_WINDOW_SHARE = 0.8;     // window advice is only tested if the window was open for 80% of the time

const { per } = require('./rooms');
const { DEFAULT_ROOM } = require('./topics');

function createLedger() {
  let open = [];
  let history = [];
  let counter = 0;
  const checkedS = new Map();     // promise id -> time of the last reading we counted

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
      window_open_s: 0,           // how long the window was open while the promise ran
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

  function windowText(openS, promisedS) {
    if (openS <= 0) return 'The window stayed shut, so this advice was not tested.';
    const min = Math.round(openS / 60);
    return `The window was open for only ${min < 1 ? 'less than 1' : min} of the ${Math.round(promisedS / 60)} min, so this advice was not fully tested.`
      .replace('only less', 'less');
  }

  // Check due promises against the latest features. Returns the promises resolved now.
  function onFeatures(f, nowS) {
    const resolved = [];
    open = open.filter((p) => {
      const until = Math.min(nowS, p.due_s);
      if (f.window_open) p.window_open_s += Math.max(0, until - (checkedS.get(p.id) || p.made_s));
      checkedS.set(p.id, until);
      if (nowS < p.due_s) return true;
      const actual = Math.round(f.co2_avg1);
      const r = { ...p, actual_ppm: actual, error_ppm: Math.abs(actual - p.predicted_ppm), resolved_s: nowS };
      const promisedS = p.due_s - p.made_s;
      const windowLate = p.needs_window_open && p.window_open_s < MIN_WINDOW_SHARE * promisedS;
      if (windowLate || (p.needs_window_open && !f.window_open) || (p.needs_fan_on && !f.fan_on)) {
        r.status = 'not_followed';
        r.diagnosis = p.needs_window_open ? windowText(p.window_open_s, promisedS)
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
  function reset() { open = []; history = []; counter = 0; checkedS.clear(); }
  const last = () => history[history.length - 1] || null;

  return { add, onFeatures, summary, reset, last, open: () => open.slice(), history: () => history.slice() };
}

function ledgerFor(flow, room = DEFAULT_ROOM) {
  return per(flow, room, 'ledger', createLedger);
}

module.exports = { createLedger, ledgerFor, MIN_WINDOW_SHARE };
