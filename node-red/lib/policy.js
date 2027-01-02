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
const NEEDS_REASON = ['fan_on', 'advise_ac', 'advise_service_fan', 'advise_break'];

// Comfort actions that a typed note may rule out ("the fan is too loud"). Leaving the room during a gas alarm is not one.
const NOTE_CAN_AVOID = ['fan_on', 'advise_open_window', 'advise_close_window', 'advise_ac', 'advise_break'];
// What the note rules out: what the AI says in this answer, plus what it said earlier about the same note.
// Not while the air is so bad that breathing comes first (breatheFirst: CO2 above 2,000 ppm), nor during a gas hazard.
function avoidedByNote(decision, state) {
  if (!state.note || state.hazardActive || state.breatheFirst) return new Set();
  return new Set([...(state.noteAvoid || []), ...(decision.note_avoid || [])]);
}

// Known problems that have a fix, but nothing has been done about them yet
function unsolved(state, forbidden, avoided) {
  const done = { fan_on: state.fanOn, advise_open_window: state.windowOpen === true, advise_close_window: state.windowOpen === false };
  const noFan = state.fanLocked || state.buildingHold;
  return (state.activeEvents || []).filter((e) => ['warning', 'high', 'critical'].includes(e.severity))
    .filter((e) => {
      const fixes = ((e.advice && e.advice.actions) || []).filter((a) => !forbidden.has(a) && !avoided.has(a) && !(noFan && FAN_ACTIONS.includes(a)));
      return fixes.some((a) => !done[a]) && !['fan_on', 'advise_open_window'].some((a) => fixes.includes(a) && done[a]);
    });
}

// state: { fanLocked, fanOn, windowOpen, hazardActive, buildingHold, activeEvents: [{type, advice}], lastFanCmdS, nowS }
// note, noteAvoid, breatheFirst: see avoidedByNote. question: true when somebody asked something.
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
  const avoided = avoidedByNote(decision, state);
  if (new Set(types).size !== types.length) errors.push('the same action appears twice');
  if (types.includes('no_action') && types.length > 1) errors.push('no_action must be the only action');
  // A question may be answered with words alone ("No, keep the window shut")
  if (types.includes('no_action') && !state.question) {
    for (const e of unsolved(state, forbidden, avoided)) errors.push(`no_action is not enough: ${e.type} is active and nothing is being done; choose another allowed action`);
  }

  for (const a of actions) {
    if (a.type === 'advise_leave_room' && !state.hazardActive) {
      errors.push('advise_leave_room is for gas or fire only (advise_break = a short break outside)');
      continue;
    }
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
    if (avoided.has(a.type)) {
      errors.push(`${a.type} goes against the occupant's note; choose another allowed action`);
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

module.exports = { LIMITS, NEEDS_REASON, NOTE_CAN_AVOID, checkPolicy };
