// Shared test data for the AI checks: a fact sheet, a good decision, and room states.
const FACTS = [
  { value: 1380, source: 'CO2 now (ppm)' },
  { value: 21, source: 'CO2 trend (ppm/min)' },
  { value: 26.4, source: 'temperature now (C)' },
  { value: 62, source: 'humidity now (%)' },
  { value: 4, source: 'people (CO2 estimate)' },
  { value: 1160, source: 'forecast: fan on, 10 min (ppm)' },
  { value: 830, source: 'forecast: open window, 10 min (ppm)' },
  { value: 1450, source: 'forecast: no change, 10 min (ppm)' },
  { value: 10, source: 'forecast horizon (min)' },
  { value: 1000, source: 'CO2 guideline (ppm)' },
];

function goodDecision(overrides = {}) {
  return {
    room_status: 'STUFFY',
    headline: 'Stale air: CO2 at 1,380 ppm and rising',
    explanation: 'CO2 is 1,380 ppm and rising 21 ppm/min with about 4 people and the window shut. '
      + 'Turning the fan on should bring it to about 1,160 ppm in 10 minutes; opening the window, about 830.',
    photo_observations: { people_count: 4, window_open: false },
    actions: [
      { type: 'fan_on', duration_min: 15, reason: 'Clear stale air quickly' },
      { type: 'advise_open_window', reason: 'Opening the window works best (forecast 830 ppm)' },
    ],
    confidence: 'high',
    ...overrides,
  };
}

const CALM_STATE = {
  fanLocked: false, fanOn: false, hazardActive: false, nowS: 10_000, lastFanCmdS: null,
  activeEvents: [{ type: 'poor_ventilation', advice: { actions: ['advise_open_window', 'fan_on'], forbid: ['advise_close_window'] } }],
};
const LPG_STATE = {
  ...CALM_STATE, fanLocked: true, hazardActive: true,
  activeEvents: [{ type: 'lpg_leak', advice: { actions: ['advise_leave_room'], forbid: ['fan_on', 'fan_off'] } }],
};
const OUTDOOR_STATE = {
  ...CALM_STATE,
  activeEvents: [{ type: 'outdoor_pollution', advice: { actions: ['advise_close_window'], forbid: ['advise_open_window', 'fan_on'] } }],
};
// Stale air inside AND severe smog outside: a window or the fan would only pull the smog in
const SMOG_STATE = {
  ...CALM_STATE,
  activeEvents: [{ type: 'stale_and_smog', advice: { actions: ['advise_close_window', 'advise_break'], forbid: ['advise_open_window', 'fan_on'] } }],
};
const NO_EVENT_STATE = { ...CALM_STATE, activeEvents: [] };

module.exports = { FACTS, goodDecision, CALM_STATE, LPG_STATE, OUTDOOR_STATE, SMOG_STATE, NO_EVENT_STATE };
