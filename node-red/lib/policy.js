// Check 3 of 3: the action policy. Even a well-formed, well-grounded answer is refused if
// it asks for something unsafe. The edge ALSO refuses fan commands while locked (defence in depth).
const LIMITS = {
  fanMinMin: 5,
  fanMaxMin: 30,
  acMinC: 22,
  acMaxC: 28,
  fanCmdGapS: 300,        // at most one fan command per 5 minutes
};

const FAN_ACTIONS = ['fan_on', 'fan_off'];
// These must fix something: an active event must call for them. "Service the fan" needs the
// weak_fan event, i.e. an Air Audit that MEASURED the fan as weak (the AI may not guess it).
const NEEDS_REASON = ['fan_on', 'advise_ac', 'advise_service_fan'];

// state: { fanLocked, fanOn, hazardActive, buildingHold, activeEvents: [{type, advice}], lastFanCmdS, nowS }
// buildingHold: a gas alarm in ANOTHER room of the building (building.js): no switching anywhere.
function checkPolicy(decision, state) {
  const errors = [];
  const approved = [];
  const actions = Array.isArray(decision.actions) ? decision.actions : [];
  const forbidden = new Map();
  for (const e of state.activeEvents || []) {
    for (const a of (e.advice && e.advice.forbid) || []) if (!forbidden.has(a)) forbidden.set(a, e.type);
  }

  // Room status must match reality
  if (decision.room_status === 'HAZARD' && !state.hazardActive) errors.push('room_status HAZARD but no gas hazard is active');
  if (state.hazardActive && decision.room_status !== 'HAZARD') errors.push('a gas hazard is active: room_status must be HAZARD');

  const types = actions.map((a) => a.type);
  if (new Set(types).size !== types.length) errors.push('the same action appears twice');
  if (types.includes('no_action') && types.length > 1) errors.push('no_action must be the only action');

  for (const a of actions) {
    if (FAN_ACTIONS.includes(a.type) && (state.fanLocked || state.hazardActive)) {
      errors.push(`${a.type} refused: the fan is locked during a gas hazard (switching can spark)`);
      continue;
    }
    if (FAN_ACTIONS.includes(a.type) && state.buildingHold) {
      errors.push(`${a.type} refused: gas alarm in another room of the building (no switching anywhere)`);
      continue;
    }
    if (forbidden.has(a.type)) {
      errors.push(`${a.type} is wrong for the active event ${forbidden.get(a.type)}`);
      continue;
    }
    if (NEEDS_REASON.includes(a.type)
        && !(state.activeEvents || []).some((e) => ((e.advice && e.advice.actions) || []).includes(a.type))) {
      errors.push(`${a.type} needs an active event that calls for it (nothing to fix right now)`);
      continue;
    }
    if (a.type === 'fan_on' && !(a.duration_min >= LIMITS.fanMinMin && a.duration_min <= LIMITS.fanMaxMin)) {
      errors.push(`fan_on duration must be ${LIMITS.fanMinMin}-${LIMITS.fanMaxMin} min (got ${a.duration_min})`);
      continue;
    }
    if (a.type === 'advise_ac' && !(a.setpoint_c >= LIMITS.acMinC && a.setpoint_c <= LIMITS.acMaxC)) {
      errors.push(`AC setpoint must be ${LIMITS.acMinC}-${LIMITS.acMaxC} C (got ${a.setpoint_c})`);
      continue;
    }
    if (FAN_ACTIONS.includes(a.type)) {
      const wantOn = a.type === 'fan_on';
      if (Boolean(state.fanOn) === wantOn) continue;           // already in that state: harmless no-op
      if (state.lastFanCmdS !== null && state.lastFanCmdS !== undefined
          && state.nowS - state.lastFanCmdS < LIMITS.fanCmdGapS) {
        errors.push('only one fan command per 5 minutes');
        continue;
      }
    }
    approved.push(a);
  }
  return { ok: errors.length === 0, errors, approved };
}

module.exports = { LIMITS, checkPolicy };
