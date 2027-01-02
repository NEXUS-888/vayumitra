// Correlation rules: how VayuMitra turns features into EVENTS (BUILD_PLAN 4.5).
//
// Each rule is a row in a table, written to be read by people:
//   enter    - ALL of these must hold (for minDurationS seconds) to start the event
//   exit     - ANY of these ends it (separate from enter = hysteresis, no flicker)
//   support  - extra signals that make us more sure (confidence = share that agree)
//   evidence - feature values copied into the event (the AI sees exactly these numbers)
//   advice   - action types that fit, and ones that must never be suggested
//
// Each condition is [plain-English label, check(f, ctx)]. The labels are shown to judges,
// in the Copilot UI ("why"), and sent to the AI as reasons.
//   f   = latest feature message from the edge (edge/features.py)
//   ctx = what the engine knows besides features (gas alarm, sensor health, fan timer, camera)
//
// Thresholds and their sources: docs/INTELLIGENCE.md

const T = {
  co2High: 1000,          // ppm: common indoor guideline (ASHRAE 62.1 practice)
  co2Clear: 900,
  co2VeryHigh: 1500,      // ppm: severity goes up
  co2VeryHighClear: 1400,
  tempSteady: 2.0,        // C per 10 min: slower than this is "not rising"
  crowdCo2: 6,            // people (CO2 estimate alone)
  crowdWithVoice: 5,      // people, when the microphone also hears voices
  crowdClear: 3,
  mismatch: 3,            // people: camera vs CO2 estimate
  cameraMaxAgeS: 600,
  heatIndexHot: 30,       // C "feels like" (NOAA caution band starts ~27-32 C)
  heatIndexVeryHot: 32,
  heatIndexClear: 28,
  tempRising: 0.2,        // C per 10 min
  dewMuggy: 20,           // C dew point: "oppressive" for most people
  dewClear: 18,
  muggyMaxTemp: 28,       // above this it is a heat problem, not a damp one
  pmLimit: 60,            // ug/m3: India NAAQS 24-hour PM2.5 limit
  pmClear: 50,
  smogVeryPoor: 121,      // ug/m3 outside: "very poor" on India's air quality index
  co2BreatheFirst: 2000,  // ppm: so stale that some outdoor air is needed, smog or not
  pmCookingClear: 40,
  pmRising: 2,            // ug/m3 per min
  pmCooking: 5,           // ug/m3 per min
  pmSharp: 100,           // ug/m3 per min: only combustion rises this fast
  gasSome: 8.5,           // Rs/R0: clean air ~9.8, alarm 0.8; below 8.5 = vapours present
  gasFallingFast: -0.3,   // Rs/R0 per min
  fireTempRising: 1.0,    // C per 10 min
  fireCo2Rising: 5,       // ppm per min
  noiseHigh: 55,          // dBA
  noiseClear: 50,
  fanNotHelpingS: 600,    // fan on this long and CO2 still rising
  weakFanPct: 60,         // Air Audit: fan moves under 60% of its rated air -> needs service
  weakFanClear: 80,       // a later audit at 80%+ = repaired
  persistS: 120,          // default persistence before an event starts
};

// ---------- small helpers ----------
const healthy = (sensor) => [`${sensor.toUpperCase()} sensor healthy`, (f, ctx) => ctx.healthy(sensor)];
const smokeSigns = (f) => f.pm25_slope >= T.pmSharp && f.temp_slope >= T.fireTempRising && f.co2_slope >= T.fireCo2Rising;
const num = (x, d = 0) => (typeof x === 'number' && Number.isFinite(x)
  ? x.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : '?');
const people = (n) => `${n} ${n === 1 ? 'person' : 'people'}`;
const signed = (x, d = 0) => (x >= 0 ? '+' : '') + num(x, d);
// Heat and damp air forbid the fan. Once the air is stale too, breathing comes first and the fan is needed.
const staleFirst = ['the air is stale now, and that comes first',
  (f, ctx) => (ctx.isActive('poor_ventilation') || ctx.isActive('stale_and_smog')) && f.co2_avg1 >= T.co2High];

// PM2.5 outside. Without an outdoor reading: dirty air with the window open (and nobody cooking)
// is a sign that it comes from outside. undefined = we don't know.
function outdoorPm(f) {
  if (typeof f.outdoor_pm25 === 'number') return f.outdoor_pm25;
  return f.window_open && f.gas_rs_r0 >= T.gasSome ? f.pm25_avg1 : undefined;
}
// The window AND the fan bring in outdoor air. In severe smog neither may be used, whichever event
// asks for it (stale air, a crowd, a weak fan...), until CO2 is so high that breathing comes first.
const BRINGS_AIR_IN = ['advise_open_window', 'fan_on'];
function smogBlocks(f) {
  if (!(outdoorPm(f) >= T.smogVeryPoor)) return [];
  return f.co2_avg1 >= T.co2BreatheFirst ? ['advise_open_window'] : BRINGS_AIR_IN;
}
// A rule's advice for the situation right now
function adviceNow(rule, f = {}) {
  const advice = rule.adviceFor ? rule.adviceFor(f) : rule.advice;
  const blocked = rule.hazard || rule.id === 'cooking_fumes' ? [] : smogBlocks(f).filter((a) => advice.actions.includes(a));
  if (!blocked.length) return advice;
  return { ...advice, actions: [...new Set([...advice.actions.filter((a) => !blocked.includes(a)), 'advise_break'])],
    forbid: [...new Set([...advice.forbid, ...blocked])] };
}

// ---------- the rule table ----------
const RULES = [
  // ===== Hazards: started straight from the edge gas alarm, then classified =====
  {
    id: 'smoke_fire',
    label: 'Smoke / fire',
    severity: 'critical',
    hazard: true,
    minDurationS: 0,
    enter: [
      ['gas alarm on, or gas reading falling fast', (f, ctx) => ctx.alarm || f.gas_slope <= T.gasFallingFast],
      ['PM2.5 rising sharply (100+ ug/m3 per min)', (f) => f.pm25_slope >= T.pmSharp],
      ['temperature rising', (f) => f.temp_slope >= T.fireTempRising],
      ['CO2 rising', (f) => f.co2_slope >= T.fireCo2Rising],
    ],
    exit: [['gas alarm cleared and smoke falling', (f, ctx) => !ctx.alarm && f.pm25_slope <= 0]],
    support: [
      ['humidity falling (fire dries the air)', (f) => f.rh_slope < 0],
      ['edge gas alarm on', (f, ctx) => ctx.alarm],
      ['PM2.5 above 300 ug/m3', (f) => f.pm25_avg1 >= 300],
    ],
    evidence: ['pm25_avg1', 'pm25_slope', 'temp_avg1', 'temp_slope', 'co2_avg1', 'co2_slope', 'gas_rs_r0'],
    advice: { actions: ['advise_leave_room'], forbid: ['fan_on', 'fan_off'] },
    summary: (e) => `Smoke and heat rising together (PM2.5 ${num(e.pm25_avg1)} ug/m3, ${signed(e.pm25_slope)}/min; `
      + `temperature ${signed(e.temp_slope, 1)} C per 10 min): likely fire.`,
  },
  {
    id: 'lpg_leak',
    label: 'LPG leak',
    severity: 'critical',
    hazard: true,
    minDurationS: 0,
    enter: [
      ['gas alarm on (raised by the edge)', (f, ctx) => ctx.alarm],
      ['no combustion signs (smoke, heat and CO2 not rising together)', (f) => !smokeSigns(f)],
      ['not already classified as smoke/fire', (f, ctx) => !ctx.isActive('smoke_fire')],
    ],
    exit: [
      ['gas alarm cleared', (f, ctx) => !ctx.alarm],
      ['combustion signs seen (re-classified as smoke/fire)', (f) => smokeSigns(f)],
    ],
    support: [
      ['particles steady (no smoke)', (f) => Math.abs(f.pm25_slope) < 5],
      ['temperature steady (no flame)', (f) => f.temp_slope < T.fireTempRising],
      ['gas reading falling before the alarm', (f) => f.gas_slope < 0],
    ],
    evidence: ['gas_rs_r0', 'gas_slope', 'pm25_avg1', 'pm25_slope', 'temp_slope', 'co2_slope'],
    advice: { actions: ['advise_leave_room'], forbid: ['fan_on', 'fan_off'] },
    summary: (e) => `Gas sensor at Rs/R0 ${num(e.alarm_gas_rs_r0 ?? e.gas_rs_r0, 2)} with no smoke or heat: likely LPG leak. `
      + `Alarm raised on the device in ${num(e.alarm_latency_ms)} ms; fan locked.`,
  },

  // ===== Sensor health (also runs during hazards) =====
  {
    id: 'sensor_fault',
    label: 'Sensor fault',
    severity: 'warning',
    duringHazard: true,
    minDurationS: 0,
    enter: [['a sensor is frozen, silent or jumped impossibly', (f, ctx) => ctx.faulty.length > 0]],
    exit: [['no sensor fault for 2 minutes', (f, ctx) => ctx.faulty.length === 0]],
    support: [
      ['frozen or silent for a while (not a one-off glitch)',
        (f) => (f.fault_flatline || []).length + (f.fault_missing || []).length > 0],
      ['other sensors look normal', (f, ctx) => ctx.faulty.length === 1],
    ],
    evidence: ['fault_flatline', 'fault_jump', 'fault_missing'],
    advice: { actions: ['advise_check_sensor'], forbid: ['fan_on', 'advise_open_window', 'advise_close_window'] },
    summary: (e) => `${e.faulty_sensors.join(', ').toUpperCase()} sensor `
      + `${(e.fault_missing || []).length ? 'not responding' : (e.fault_flatline || []).length ? 'frozen (no normal jitter)' : 'jumped impossibly fast'}; `
      + 'its readings are ignored until it recovers.',
  },

  // ===== Air quality =====
  {
    // Two problems that want opposite things: open the window (CO2) and keep it shut (smog). Fixed rules
    // only set the limits here; weighing one against the other is the AI's job, with a forecast for both.
    id: 'stale_and_smog',
    label: 'Stale air inside, smog outside',
    severity: 'warning',
    severityFor: (f, current) => (f.co2_avg1 >= (current === 'high' ? T.co2VeryHighClear : T.co2VeryHigh)
      ? 'high' : 'warning'),
    enter: [
      ['CO2 at or above 1,000 ppm', (f) => f.co2_avg1 >= T.co2High],
      ['PM2.5 outside at or above 60 ug/m3 (India 24-h limit)', (f) => outdoorPm(f) >= T.pmLimit],
      healthy('co2'),
    ],
    exit: [
      ['CO2 below 900 ppm', (f) => f.co2_avg1 < T.co2Clear],
      ['the air outside is clean again', (f) => typeof f.outdoor_pm25 === 'number' && f.outdoor_pm25 < T.pmClear],
      ['window shut and no outdoor reading: smog can no longer be seen', (f) => outdoorPm(f) === undefined],
    ],
    support: [
      ['people in the room', (f) => f.occ_co2 >= 1],
      ['CO2 rising', (f) => f.co2_slope > 0],
      ['outdoor reading available', (f) => typeof f.outdoor_pm25 === 'number'],
    ],
    evidence: ['co2_avg1', 'co2_slope', 'occ_co2', 'pm25_avg1', 'outdoor_pm25', 'heat_index_c', 'window_open', 'fan_on'],
    advice: { actions: ['advise_close_window', 'advise_break', 'fan_on', 'advise_open_window'], forbid: [] },
    adviceFor: (f) => {
      const blocked = smogBlocks(f);
      const ok = ['advise_close_window', 'advise_break', ...BRINGS_AIR_IN].filter((a) => !blocked.includes(a));
      return { actions: f.heat_index_c >= T.heatIndexHot ? [...ok, 'advise_ac'] : ok, forbid: blocked, ac_mode: 'cool' };
    },
    summary: (e) => `CO2 ${num(e.co2_avg1)} ppm inside, but the air outside is dirty `
      + `(PM2.5 ${num(e.outdoor_pm25 ?? e.pm25_avg1)} ug/m3): fresh air and clean air are not the same today.`,
  },
  {
    id: 'poor_ventilation',
    label: 'Poor ventilation (stale air)',
    severity: 'warning',
    // Up to 'high' at 1,500 ppm; back to 'warning' only below 1,400 (no flapping)
    severityFor: (f, current) => (f.co2_avg1 >= (current === 'high' ? T.co2VeryHighClear : T.co2VeryHigh)
      ? 'high' : 'warning'),
    enter: [
      ['CO2 at or above 1,000 ppm', (f) => f.co2_avg1 >= T.co2High],
      ['CO2 rising, or already very high', (f) => f.co2_slope > 0 || f.co2_avg1 >= T.co2VeryHigh],
      ['humidity not falling (breathing adds moisture), or CO2 already very high',
        (f) => f.rh_slope >= 0 || f.co2_avg1 >= T.co2VeryHigh],
      ['temperature not rising (cause is breathing, not heat)', (f) => f.temp_slope < T.tempSteady],
      ['no smog outside (that is its own event)', (f) => !(outdoorPm(f) >= T.pmLimit)],
      healthy('co2'),
    ],
    exit: [['CO2 below 900 ppm', (f) => f.co2_avg1 < T.co2Clear],
      ['smog outside: handled as "stale air inside, smog outside"', (f, ctx) => ctx.isActive('stale_and_smog')]],
    support: [
      ['window shut', (f) => !f.window_open],
      ['microphone hears people', (f) => f.occ_voice === 'present'],
      ['humidity rising', (f) => f.rh_slope > 0.5],
      ['CO2 above 1,200 ppm', (f) => f.co2_avg1 >= 1200],
      ['fan off', (f) => !f.fan_on],
    ],
    evidence: ['co2_avg1', 'co2_slope', 'rh_avg1', 'rh_slope', 'temp_avg1', 'occ_co2', 'window_open', 'fan_on'],
    advice: { actions: ['advise_open_window', 'fan_on'], forbid: ['advise_close_window'] },
    summary: (e) => `CO2 ${num(e.co2_avg1)} ppm and ${e.co2_slope < 0 ? 'falling' : 'rising'} ${num(Math.abs(e.co2_slope))} ppm/min `
      + `with the window ${e.window_open ? 'open' : 'shut'} (about ${people(e.occ_co2)}).`,
  },
  {
    id: 'crowding',
    label: 'Crowded room',
    severity: 'info',
    enter: [
      ['6+ people by the CO2 balance, or 5+ with voices heard',
        (f) => f.occ_co2 >= T.crowdCo2 || (f.occ_voice === 'present' && f.occ_co2 >= T.crowdWithVoice)],
      ['occupancy estimate settled (ventilation not just changed)', (f) => !f.occ_settling],
      healthy('co2'),
    ],
    exit: [['3 or fewer people', (f) => f.occ_co2 <= T.crowdClear]],
    support: [
      ['microphone hears voices', (f) => f.occ_voice === 'present'],
      ['noise above 50 dBA', (f) => f.noise_avg5 >= 50],
      ['CO2 rising', (f) => f.co2_slope > 0],
      ['camera agrees (5+ people)', (f, ctx) => ctx.camera !== null && ctx.camera.people >= T.crowdWithVoice],
    ],
    evidence: ['occ_co2', 'occ_voice', 'noise_avg5', 'co2_avg1', 'co2_slope'],
    advice: { actions: ['advise_open_window', 'fan_on'], forbid: [] },
    summary: (e) => `About ${people(e.occ_co2)} by the CO2 balance; microphone: ${String(e.occ_voice).replace('_', ' ')}.`,
  },
  {
    id: 'occupancy_mismatch',
    label: 'Camera and CO2 disagree on people',
    severity: 'info',
    minDurationS: 0,
    enter: [
      ['recent camera count', (f, ctx) => ctx.camera !== null && ctx.camera.ageS <= T.cameraMaxAgeS],
      ['camera and CO2 estimate differ by 3+ people',
        (f, ctx) => ctx.camera !== null && Math.abs(ctx.camera.people - f.occ_co2) >= T.mismatch],
      healthy('co2'),
    ],
    exit: [
      ['camera and CO2 agree again',
        (f, ctx) => ctx.camera !== null && Math.abs(ctx.camera.people - f.occ_co2) < T.mismatch],
      ['camera count too old', (f, ctx) => ctx.camera === null || ctx.camera.ageS > T.cameraMaxAgeS],
    ],
    support: [
      ['microphone hears people', (f) => f.occ_voice === 'present'],
      ['window shut', (f) => !f.window_open],
    ],
    evidence: ['occ_co2', 'occ_voice', 'window_open', 'co2_avg1'],
    advice: { actions: ['advise_open_window', 'advise_check_sensor'], forbid: [] },
    summary: (e) => `Camera counts ${people(e.camera_people)} but the CO2 balance suggests ${e.occ_co2}: `
      + 'ventilation is better or worse than assumed, or a sensor is off.',
  },
  {
    id: 'fan_not_helping',
    label: 'Fan is not enough',
    severity: 'warning',
    minDurationS: 60,
    enter: [
      ['fan on for 10+ minutes', (f, ctx) => ctx.fanOnForS >= T.fanNotHelpingS],
      ['CO2 still rising', (f) => f.co2_slope > 0],
      ['CO2 at or above 1,000 ppm', (f) => f.co2_avg1 >= T.co2High],
      healthy('co2'),
    ],
    exit: [
      ['CO2 no longer rising', (f) => f.co2_slope <= 0],
      ['fan switched off', (f) => !f.fan_on],
    ],
    support: [
      ['CO2 rising 10+ ppm/min', (f) => f.co2_slope >= 10],
      ['window shut', (f) => !f.window_open],
      ['6+ people', (f) => f.occ_co2 >= T.crowdCo2],
    ],
    evidence: ['co2_avg1', 'co2_slope', 'occ_co2', 'window_open'],
    advice: { actions: ['advise_open_window'], forbid: [] },
    summary: (e) => `Fan on for ${num(e.fan_on_min)} min but CO2 is still rising `
      + `(${num(e.co2_slope)} ppm/min at ${num(e.co2_avg1)} ppm): the fan alone is not enough.`,
  },
  {
    // Air Audit (edge/air_audit.py): in an empty room the CO2 decay MEASURES the real ventilation.
    // Nothing else in the room can see a clogged filter; this rule turns that measurement into advice.
    id: 'weak_fan',
    label: 'Fan is weaker than it should be',
    severity: 'warning',
    minDurationS: 0,          // a finished, precise measurement: no need to wait
    enter: [
      ['Air Audit measured the fan below 60% of its rated air',
        (f) => typeof f.audit_fan_pct === 'number' && f.audit_fan_pct < T.weakFanPct],
    ],
    exit: [
      ['a later Air Audit found the fan at 80%+ (repaired)',
        (f) => typeof f.audit_fan_pct === 'number' && f.audit_fan_pct >= T.weakFanClear],
    ],
    support: [
      ['measurement precise (slope within 5%)', (f) => typeof f.audit_precision_pct === 'number' && f.audit_precision_pct <= 5],
      ['window shut during the test (fan alone measured)', (f) => !f.window_open],
    ],
    evidence: ['audit_fan_pct', 'audit_ach_measured', 'audit_ach_assumed', 'audit_precision_pct'],
    advice: { actions: ['advise_service_fan', 'advise_open_window'], forbid: [] },
    summary: (e) => `Air Audit: with the room empty, CO2 fell at ${num(e.audit_ach_measured, 2)} air changes per hour `
      + `instead of the ${num(e.audit_ach_assumed, 1)} expected. The fan moves only ${num(e.audit_fan_pct)}% of its `
      + 'rated air (clogged filter or worn fan).',
  },
  {
    id: 'cooking_fumes',
    label: 'Cooking fumes',
    severity: 'info',
    minDurationS: 60,
    enter: [
      ['PM2.5 high or rising', (f) => f.pm25_avg1 >= T.pmLimit || f.pm25_slope >= T.pmCooking],
      ['gas sensor sees vapours but is far above the alarm level',
        (f, ctx) => f.gas_rs_r0 < T.gasSome && !ctx.alarm],
      ['temperature rising (stove heat)', (f) => f.temp_slope > 0],
      ['humidity rising (steam)', (f) => f.rh_slope > 0],
      ['not a fire (particles not rising sharply)', (f) => f.pm25_slope < T.pmSharp],
      healthy('pm25'),
    ],
    exit: [['PM2.5 back near normal (below 40)', (f) => f.pm25_avg1 < T.pmCookingClear]],
    support: [
      ['PM2.5 above 100', (f) => f.pm25_avg1 >= 100],
      ['microphone hears someone', (f) => f.occ_voice !== 'empty'],
      ['window open', (f) => f.window_open],
    ],
    evidence: ['pm25_avg1', 'pm25_slope', 'gas_rs_r0', 'temp_slope', 'rh_slope', 'window_open', 'fan_on'],
    advice: { actions: ['fan_on', 'advise_open_window'], forbid: ['advise_leave_room'] },
    summary: (e) => `Cooking fumes: PM2.5 ${num(e.pm25_avg1)} ug/m3 with heat and steam rising; `
      + `gas sensor at ${num(e.gas_rs_r0, 1)} is far above the alarm level.`,
  },
  {
    id: 'outdoor_pollution',
    label: 'Outdoor pollution coming in',
    severity: 'warning',
    enter: [
      ['window open', (f) => f.window_open],
      ['PM2.5 at or above 60 ug/m3 (India 24-h limit)', (f) => f.pm25_avg1 >= T.pmLimit],
      ['PM2.5 rising', (f) => f.pm25_slope >= T.pmRising],
      ['CO2 normal (not stale air)', (f) => f.co2_avg1 < T.co2High],
      ['no cooking vapours on the gas sensor', (f) => f.gas_rs_r0 >= T.gasSome],
      healthy('pm25'),
    ],
    exit: [
      ['PM2.5 below 50', (f) => f.pm25_avg1 < T.pmClear],
      ['window closed', (f) => !f.window_open],
      ['the air is stale too: handled as "stale air inside, smog outside"', (f, ctx) => ctx.isActive('stale_and_smog')],
    ],
    support: [
      ['PM2.5 above 100', (f) => f.pm25_avg1 >= 100],
      ['PM10 high too (outdoor dust)', (f) => f.pm10_avg1 >= 100],
      ['CO2 below 800 ppm', (f) => f.co2_avg1 < 800],
    ],
    evidence: ['pm25_avg1', 'pm25_slope', 'pm10_avg1', 'co2_avg1', 'window_open'],
    advice: { actions: ['advise_close_window'], forbid: ['advise_open_window', 'fan_on'] },
    summary: (e) => `PM2.5 ${num(e.pm25_avg1)} ug/m3 and rising with the window open while CO2 is normal `
      + `(${num(e.co2_avg1)} ppm): the dirty air is coming from outside.`,
  },

  // ===== Comfort =====
  {
    id: 'heat_discomfort',
    label: 'Too hot',
    severity: 'warning',
    enter: [
      ['feels like 30 C or more', (f) => f.heat_index_c >= T.heatIndexHot],
      ['getting hotter, or already very hot',
        (f) => f.temp_slope > T.tempRising || f.heat_index_c >= T.heatIndexVeryHot],
      ['CO2 fine (cause is heat, not stale air)', (f) => f.co2_avg1 < T.co2High],
      ['not just stove heat (no cooking going on)', (f, ctx) => !ctx.isActive('cooking_fumes')],
      healthy('temp'),
      healthy('rh'),
    ],
    exit: [['feels like below 28 C', (f) => f.heat_index_c < T.heatIndexClear], staleFirst],
    support: [
      ['feels like 32 C or more', (f) => f.heat_index_c >= T.heatIndexVeryHot],
      ['air temperature 28 C or more', (f) => f.temp_avg1 >= 28],
      ['humid (60%+)', (f) => f.rh_avg1 >= 60],
      ['getting hotter', (f) => f.temp_slope > T.tempRising],
    ],
    evidence: ['heat_index_c', 'temp_avg1', 'temp_slope', 'rh_avg1', 'co2_avg1', 'window_open'],
    advice: { actions: ['advise_ac', 'advise_break'], forbid: ['fan_on'], ac_mode: 'cool' },
    summary: (e) => `Feels like ${num(e.heat_index_c, 1)} C (air ${num(e.temp_avg1, 1)} C, humidity `
      + `${num(e.rh_avg1)}%) while CO2 is fine at ${num(e.co2_avg1)} ppm: the cause is heat.`,
  },
  {
    id: 'muggy_air',
    label: 'Muggy, damp air',
    severity: 'info',
    enter: [
      ['dew point 20 C or more', (f) => f.dew_point_c >= T.dewMuggy],
      ['below 28 C (damp, not hot)', (f) => f.temp_avg1 < T.muggyMaxTemp],
      ['CO2 fine (moisture is not from crowding)', (f) => f.co2_avg1 < T.co2High],
      healthy('temp'),
      healthy('rh'),
    ],
    exit: [['dew point below 18 C', (f) => f.dew_point_c < T.dewClear], staleFirst],
    support: [
      ['humidity 70%+', (f) => f.rh_avg1 >= 70],
      ['humidity rising', (f) => f.rh_slope > 0],
      ['window open (humid air coming in)', (f) => f.window_open],
    ],
    evidence: ['dew_point_c', 'temp_avg1', 'rh_avg1', 'rh_slope', 'window_open'],
    advice: { actions: ['advise_ac'], forbid: ['fan_on'], ac_mode: 'dry' },
    summary: (e) => `Dew point ${num(e.dew_point_c, 1)} C at ${num(e.temp_avg1, 1)} C and `
      + `${num(e.rh_avg1)}% humidity: the air is damp, not hot. A fan only moves damp air around.`,
  },
  {
    id: 'noisy_environment',
    label: 'Noisy room',
    severity: 'info',
    minDurationS: 600,
    enter: [['noise at or above 55 dBA (5-min average)', (f) => f.noise_avg5 >= T.noiseHigh], healthy('noise')],
    exit: [['noise below 50 dBA', (f) => f.noise_avg5 < T.noiseClear]],
    support: [
      ['voices heard', (f) => f.occ_voice === 'present'],
      ['above 60 dBA', (f) => f.noise_avg5 >= 60],
    ],
    evidence: ['noise_avg5', 'occ_voice', 'occ_co2'],
    advice: { actions: [], forbid: [] },
    summary: (e) => `Noise has averaged ${num(e.noise_avg5)} dBA for over 10 minutes (comfort limit 55 dBA).`,
  },
];

const ruleById = (id) => RULES.find((r) => r.id === id);

module.exports = { THRESHOLDS: T, RULES, ruleById, smokeSigns, adviceNow };
