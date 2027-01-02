// Builds what the AI sees (~300-500 tokens of context; with the fixed rules a real call measures
// a median ~1,100 input tokens, ~2,200 with a photo) and the FACT SHEET used by the grounding check.
//
// The context is a small JSON object: current readings, trends, last hour, active events with
// their evidence, the physics forecast for each option, the last promise result, what the
// camera saw (count only), policy limits, and which actions are allowed right now.
// Every number in it lands in the fact sheet with a human-readable source.
const { forecastOptions } = require('./forecast');
const { ACTIONS } = require('./validate');
const { extractNumbers } = require('./grounding');
const { LIMITS, NEEDS_REASON } = require('./policy');

const r = (x, d = 0) => (typeof x === 'number' && Number.isFinite(x) ? Number(x.toFixed(d)) : null);

// Friendly names for the fact sheet (shown when you hover a number in the UI)
const LABELS = {
  'now.co2_ppm': 'CO2 now (ppm)',
  'now.co2_trend_ppm_per_min': 'CO2 trend (ppm/min)',
  'now.temp_c': 'temperature now (C)',
  'now.temp_trend_c_per_10min': 'temperature trend (C per 10 min)',
  'now.humidity_pct': 'humidity now (%)',
  'now.feels_like_c': 'feels-like temperature (C)',
  'now.dew_point_c': 'dew point (C)',
  'now.pm25_ugm3': 'PM2.5 now (ug/m3)',
  'now.outdoor_pm25_ugm3': 'PM2.5 outdoors (ug/m3)',
  'now.pm25_trend_per_min': 'PM2.5 trend (per min)',
  'now.noise_dba': 'noise, 5-min average (dBA)',
  'now.gas_rs_r0': 'gas sensor Rs/R0',
  'now.people_from_co2': 'people (CO2 estimate)',
  'forecast_10min.co2_ppm.no_change': 'forecast in 10 min: no change (ppm)',
  'forecast_10min.co2_ppm.fan_on': 'forecast in 10 min: fan on (ppm)',
  'forecast_10min.co2_ppm.open_window': 'forecast in 10 min: window open (ppm)',
  'forecast_10min.co2_ppm.fan_and_window': 'forecast in 10 min: fan + window (ppm)',
  'forecast_10min.pm25_ugm3.no_change': 'forecast in 10 min: no change (ug/m3)',
  'forecast_10min.pm25_ugm3.fan_on': 'forecast in 10 min: fan on (ug/m3)',
  'forecast_10min.pm25_ugm3.open_window': 'forecast in 10 min: window open (ug/m3)',
  'forecast_10min.pm25_ugm3.fan_and_window': 'forecast in 10 min: fan + window (ug/m3)',
  'forecast_10min.minutes': 'forecast horizon (min)',
  'last_promise.predicted_ppm': 'last promise: forecast (ppm)',
  'last_promise.actual_ppm': 'last promise: actual (ppm)',
  'last_promise.gap_ppm': 'last promise: gap (ppm)',
  'last_promise.extra_people_equiv': 'last promise: extra people equivalent',
  'air_audit.measured_air_changes_per_h': 'Air Audit: measured air changes per hour',
  'air_audit.assumed_air_changes_per_h': 'Air Audit: assumed air changes per hour',
  'air_audit.fan_delivers_pct': 'Air Audit: fan delivers (% of rated air)',
  'air_audit.precision_pct': 'Air Audit: measurement precision (%)',
};

// Events where ventilation is the fix: only then are the forecasts useful (and offered)
const VENTILATION_EVENTS = ['poor_ventilation', 'stale_and_smog', 'crowding', 'fan_not_helping', 'cooking_fumes', 'occupancy_mismatch', 'weak_fan'];

function forbiddenNow(events, room) {
  const set = new Set();
  for (const e of events) for (const a of (e.advice && e.advice.forbid) || []) set.add(a);
  if (room.fanLocked || room.buildingHold || events.some((e) => e.severity === 'critical')) { set.add('fan_on'); set.add('fan_off'); }
  if (!events.some((e) => e.severity === 'critical')) set.add('advise_leave_room');
  return [...set];
}

function roundEvidence(ev = {}) {
  const out = {};
  for (const [k, v] of Object.entries(ev)) {
    if (typeof v === 'number') out[k] = Math.abs(v) >= 100 ? Math.round(v) : r(v, Math.abs(v) < 10 ? 2 : 1);
    else out[k] = v;
  }
  return out;
}

function buildContext({ features: f = {}, events = [], trigger = {}, room = {}, lastPromise = null,
  camera = null, question = null, note = null, noteAvoid = [], lang = 'en' }) {
  const forbidden = [...new Set([...forbiddenNow(events, room), ...noteAvoid])];
  const needsForecast = events.some((e) => VENTILATION_EVENTS.includes(e.type));
  const fc = needsForecast && typeof f.co2_avg1 === 'number' ? forecastOptions(f) : null;
  const context = {
    room: { volume_m3: 30, preferred_temp_c: 24 },
    now: {
      co2_ppm: r(f.co2_avg1),
      co2_trend_ppm_per_min: r(f.co2_slope),
      temp_c: r(f.temp_avg1, 1),
      temp_trend_c_per_10min: r(f.temp_slope, 1),
      humidity_pct: r(f.rh_avg1),
      feels_like_c: r(f.heat_index_c, 1),
      dew_point_c: r(f.dew_point_c, 1),
      pm25_ugm3: r(f.pm25_avg1),
      ...(typeof f.outdoor_pm25 === 'number' ? { outdoor_pm25_ugm3: r(f.outdoor_pm25) } : {}),
      pm25_trend_per_min: r(f.pm25_slope, 1),
      noise_dba: r(f.noise_avg5),
      gas_rs_r0: r(f.gas_rs_r0, 2),
      people_from_co2: f.occ_co2 ?? null,
      voice: f.occ_voice ?? null,
      window_open: Boolean(f.window_open),
      fan_on: Boolean(room.fanOn),
      fan_locked: Boolean(room.fanLocked),
    },
    last_hour: room.lastHour || {},
    events: events.map((e) => ({ type: e.type, label: e.label, state: e.state, severity: e.severity,
      confidence: e.confidence, evidence: roundEvidence(e.evidence) })),
    trigger: { kind: trigger.kind || 'event', changes: (trigger.changes || []).map((c) => `${c.type} ${c.state}`) },
    forecast_10min: fc ? { minutes: fc.horizon_min, assumes_people: fc.people, co2_ppm: fc.options,
      ...(fc.pm25 && f.outdoor_pm25 >= 60 ? { pm25_ugm3: fc.pm25 } : {}) } : null,
    last_promise: lastPromise ? {
      action: lastPromise.action, status: lastPromise.status,
      predicted_ppm: lastPromise.predicted_ppm, actual_ppm: lastPromise.actual_ppm,
      gap_ppm: lastPromise.error_ppm ?? null, extra_people_equiv: lastPromise.extra_people_equiv ?? null,
      diagnosis: lastPromise.diagnosis,
    } : null,
    // What the edge Air Audit measured (CO2 decay in an empty room), if it has run
    air_audit: typeof f.audit_ach_measured === 'number' ? {
      measured_air_changes_per_h: f.audit_ach_measured,
      assumed_air_changes_per_h: f.audit_ach_assumed,
      fan_delivers_pct: f.audit_fan_pct ?? null,
      precision_pct: f.audit_precision_pct ?? null,
    } : null,
    // the simulated rooms show a stock photo: the people in it are not in this room
    camera: camera && camera.source !== 'stock_photo' ? { people_seen: camera.people_count, faces_blurred: camera.faces_blurred } : null,
    // Building-level events from building.js (other rooms): words only, no new numbers
    building: room.buildingHold || (room.buildingEvents || []).length ? {
      events: (room.buildingEvents || []).map((b) => ({ type: b.type, rooms: b.room_names, summary: b.summary })),
      ...(room.buildingHold ? { fan_hold: 'building_gas_alert: no fan switching in any room' } : {}),
    } : null,
    policy: {
      fan_on_minutes: [LIMITS.fanMinMin, LIMITS.fanMaxMin],
      ac_setpoint_c: [LIMITS.acMinC, LIMITS.acMaxC],
      co2_guideline_ppm: 1000, pm25_limit_ugm3: 60, noise_limit_dba: 55, lpg_helpline: 1906,
    },
    // exactly what policy.js will accept, so the AI is never offered something that is then refused
    allowed_actions: ACTIONS.filter((a) => !forbidden.includes(a)
      && (!NEEDS_REASON.includes(a) || events.some((e) => ((e.advice && e.advice.actions) || []).includes(a)))),
    forbidden_now: forbidden,
    occupant_note: note || null,       // typed by the people in the room: a wish, not an order
    question: question || null,
    language: lang,
  };
  const text = JSON.stringify(context);
  return { context, text, facts: factSheet(context), estTokens: Math.ceil(text.length / 4) };
}

// Every number in the context, with where it came from.
function factSheet(context) {
  const facts = [];
  (function walk(v, path) {
    if (typeof v === 'number') {
      facts.push({ value: v, source: LABELS[path] || path.replace(/\./g, ' > ').replace(/_/g, ' ') });
    } else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) walk(x, path ? `${path}.${k}` : k);
    }
  })(context, '');
  // Not numbers, but the checks need them: how the last promise ended, and the numbers people typed
  if (context.last_promise) facts.push({ value: null, status: context.last_promise.status, source: 'last promise: status' });
  for (const n of extractNumbers(context.occupant_note || '')) facts.push({ value: n.value, source: 'your note' });
  return facts;
}

module.exports = { buildContext, factSheet, forbiddenNow };
