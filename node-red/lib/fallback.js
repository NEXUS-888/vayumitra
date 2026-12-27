// Deterministic fallback answers, used when the AI can't be used or its answer fails the
// checks twice. Same JSON shape as a Gemini answer, and it still goes through the policy check.
const TEMPLATES = {
  lpg_leak: { status: 'HAZARD', headline: 'Gas leak: leave the room now',
    actions: [{ type: 'advise_leave_room', reason: 'Close the regulator, touch no switches, leave, call 1906' }] },
  smoke_fire: { status: 'HAZARD', headline: 'Smoke and heat: leave the room now',
    actions: [{ type: 'advise_leave_room', reason: 'Possible fire: get everyone out, then call for help' }] },
  poor_ventilation: { status: 'STUFFY', headline: 'Stale air: let fresh air in',
    actions: [{ type: 'fan_on', duration_min: 15, reason: 'Exchange stale air' }, { type: 'advise_open_window', reason: 'Fresh air works fastest' }] },
  fan_not_helping: { status: 'STUFFY', headline: 'The fan is not enough: open the window',
    actions: [{ type: 'advise_open_window', reason: 'CO2 keeps rising with the fan on' }] },
  crowding: { status: 'STUFFY', headline: 'Crowded room: keep fresh air coming in',
    actions: [{ type: 'advise_open_window', reason: 'Many people breathing in a small room' }] },
  heat_discomfort: { status: 'UNCOMFORTABLE', headline: 'Too hot: use the AC, not the fan',
    actions: [{ type: 'advise_ac', setpoint_c: 26, mode: 'cool', reason: 'The cause is heat, not stale air' }] },
  muggy_air: { status: 'UNCOMFORTABLE', headline: 'Damp air: AC dry mode helps',
    actions: [{ type: 'advise_ac', setpoint_c: 26, mode: 'dry', reason: 'A fan only moves damp air around' }] },
  cooking_fumes: { status: 'STUFFY', headline: 'Cooking fumes: run the exhaust fan',
    actions: [{ type: 'fan_on', duration_min: 15, reason: 'Clear cooking particles' }] },
  outdoor_pollution: { status: 'UNCOMFORTABLE', headline: 'Dirty air outside: close the window',
    actions: [{ type: 'advise_close_window', reason: 'The particles are coming from outside' }] },
  noisy_environment: { status: 'UNCOMFORTABLE', headline: 'It has been noisy for a while',
    actions: [{ type: 'no_action', reason: 'Noise is a comfort issue; no device action helps' }] },
  sensor_fault: { status: 'SENSOR_FAULT', headline: 'A sensor needs checking',
    actions: [{ type: 'advise_check_sensor', reason: 'Its readings are ignored until it recovers' }] },
  weak_fan: { status: 'STUFFY', headline: 'The fan needs service: it moves too little air',
    actions: [{ type: 'advise_service_fan', reason: 'Measured airflow is far below the rated value: clean the filter' },
      { type: 'advise_open_window', reason: 'Until then, a window brings in the fresh air the fan cannot' }] },
  occupancy_mismatch: { status: 'STUFFY', headline: 'Camera and CO2 disagree on people',
    actions: [{ type: 'advise_check_sensor', reason: 'Ventilation or a sensor may be off' }] },
};
const RANK = { critical: 4, high: 3, warning: 2, info: 1 };

function primaryEvent(events) {
  return [...events].sort((a, b) => (RANK[b.severity] || 0) - (RANK[a.severity] || 0))[0] || null;
}

// The answer is about the most severe event; between equally severe ones, the one that just
// started (the reason for this call). A gas hazard always wins.
function mainEvent(events, batch) {
  const top = primaryEvent(events);
  const fresh = (batch.changes || []).filter((c) => c.state === 'started').map((c) => c.type);
  const pick = events.find((e) => fresh.includes(e.type) && TEMPLATES[e.type]
    && (RANK[e.severity] || 0) === (RANK[top && top.severity] || 0));
  return pick || top;
}

function fallbackDecision({ batch = {}, events = [], reason = 'failed_checks', waitS = null }) {
  const main = mainEvent(events, batch);
  const tpl = main ? TEMPLATES[main.type] : null;
  let headline = tpl ? tpl.headline : 'The air is fine right now';
  let explanation = main ? main.summary : 'No problems detected: readings are within comfortable limits.';
  let actions = tpl ? tpl.actions.map((a) => ({ ...a })) : [{ type: 'no_action', reason: 'Nothing to fix' }];
  const status = tpl ? tpl.status : 'GOOD';

  if (batch.kind === 'question') {
    const why = reason === 'quota' ? `The AI is resting to stay within its free quota; try again in about ${waitS || 60} seconds.`
      : reason === 'no_recording' ? 'Replay mode answers only with recorded real AI runs; this question was not recorded.'
        : /^(http_|timeout|network|rate_limited|ai_off)/.test(reason) ? 'Gemini is not answering right now, so here is the rule-based summary.'
          : reason === 'gas_alarm_started' ? 'A gas alarm started while the AI was thinking, so here is the rule-based summary.'
            : 'The AI answer could not be verified, so here is the rule-based summary.';
    explanation = `${why} ${main ? main.summary : 'No problems detected right now.'}`;
    headline = main ? headline : 'No problems detected';
  }
  return {
    room_status: status,
    headline,
    explanation,
    photo_observations: { people_count: null, window_open: null },
    actions,
    confidence: main ? main.confidence || 'medium' : 'high',
  };
}

// If the fallback text has a number the fact sheet can't confirm, use a number-free version.
function numberFree(decision) {
  return { ...decision, explanation: 'See the live readings and event details for the numbers.' };
}

module.exports = { TEMPLATES, fallbackDecision, primaryEvent, numberFree };
