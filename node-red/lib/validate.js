// Checks 1 and 2 of 3 on every AI answer (check 3, action policy, is in policy.js).
//   1. Schema:    valid JSON, required fields, allowed values, length limits, nothing extra.
//   2. Grounding: every number the AI writes must come from the context and mean the same thing
//                 there (grounding.js).
const { checkPolicy, NOTE_CAN_AVOID } = require('./policy');
const { checkGrounding, extractNumbers } = require('./grounding');

const STATUSES = ['GOOD', 'STUFFY', 'UNCOMFORTABLE', 'HAZARD', 'SENSOR_FAULT'];
const ACTIONS = ['fan_on', 'fan_off', 'advise_open_window', 'advise_close_window', 'advise_ac',
  'advise_leave_room', 'advise_break', 'advise_check_sensor', 'advise_service_fan', 'no_action'];
const CONFIDENCE = ['low', 'medium', 'high'];
const TOP_KEYS = ['room_status', 'headline', 'explanation', 'photo_observations', 'actions', 'confidence'];
const OPTIONAL_KEYS = ['note_avoid'];       // answers saved before 30 December 2026 don't have it
const ACTION_KEYS = ['type', 'duration_min', 'setpoint_c', 'mode', 'reason'];
const MAX_HEADLINE_WORDS = 12;
const MAX_EXPLANATION_WORDS = 60;

const words = (s) => String(s).trim().split(/\s+/).filter(Boolean).length;

function parseResponse(text) {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, error: 'empty response' };
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try {
    const value = JSON.parse(cleaned);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, error: 'response is not a JSON object' };
    return { ok: true, value };
  } catch (err) {
    return { ok: false, error: `invalid JSON: ${err.message}` };
  }
}

function checkSchema(d) {
  const errors = [];
  for (const k of TOP_KEYS) if (!(k in d)) errors.push(`missing field ${k}`);
  for (const k of Object.keys(d)) if (!TOP_KEYS.includes(k) && !OPTIONAL_KEYS.includes(k)) errors.push(`unexpected field ${k}`);
  if ('room_status' in d && !STATUSES.includes(d.room_status)) errors.push(`room_status must be one of ${STATUSES.join(', ')}`);
  if ('confidence' in d && !CONFIDENCE.includes(d.confidence)) errors.push(`confidence must be low, medium or high`);
  if ('headline' in d) {
    if (typeof d.headline !== 'string' || !d.headline.trim()) errors.push('headline must be text');
    else if (words(d.headline) > MAX_HEADLINE_WORDS) errors.push(`headline over ${MAX_HEADLINE_WORDS} words`);
  }
  if ('explanation' in d) {
    if (typeof d.explanation !== 'string' || !d.explanation.trim()) errors.push('explanation must be text');
    else if (words(d.explanation) > MAX_EXPLANATION_WORDS) errors.push(`explanation over ${MAX_EXPLANATION_WORDS} words`);
  }
  if ('note_avoid' in d && !(Array.isArray(d.note_avoid) && d.note_avoid.every((a) => NOTE_CAN_AVOID.includes(a)))) {
    errors.push(`note_avoid must be a list with only: ${NOTE_CAN_AVOID.join(', ')}`);
  }
  if ('photo_observations' in d) {
    const p = d.photo_observations;
    if (!p || typeof p !== 'object') errors.push('photo_observations must be an object');
    else {
      if (!(p.people_count === null || (Number.isInteger(p.people_count) && p.people_count >= 0))) errors.push('photo_observations.people_count must be a whole number or null');
      if (!(p.window_open === null || typeof p.window_open === 'boolean')) errors.push('photo_observations.window_open must be true, false or null');
    }
  }
  if ('actions' in d) {
    if (!Array.isArray(d.actions) || d.actions.length < 1 || d.actions.length > 4) errors.push('actions must be a list of 1-4 items');
    else {
      d.actions.forEach((a, i) => {
        if (!a || typeof a !== 'object') { errors.push(`action ${i + 1} must be an object`); return; }
        if (!ACTIONS.includes(a.type)) errors.push(`action ${i + 1}: unknown type ${a.type}`);
        for (const k of Object.keys(a)) if (!ACTION_KEYS.includes(k)) errors.push(`action ${i + 1}: unexpected field ${k}`);
        if (typeof a.reason !== 'string' || a.reason.length > 200) errors.push(`action ${i + 1}: reason must be text up to 200 characters`);
        if (a.type === 'fan_on' && !Number.isInteger(a.duration_min)) errors.push('fan_on needs a whole-number duration_min');
        if (a.type === 'advise_ac') {
          if (typeof a.setpoint_c !== 'number') errors.push('advise_ac needs setpoint_c');
          if (!['cool', 'dry'].includes(a.mode)) errors.push('advise_ac mode must be cool or dry');
        }
      });
    }
  }
  return { ok: errors.length === 0, errors };
}

// All three checks on a raw AI reply.
function runChecks(text, facts, state) {
  const parsed = parseResponse(text);
  if (!parsed.ok) {
    return { pass: false, value: null, checks: { schema: false, grounding: false, policy: false }, errors: [parsed.error], map: [], approved: [] };
  }
  const d = parsed.value;
  const s = checkSchema(d);
  const g = s.ok ? checkGrounding(d, facts) : { ok: false, errors: [], map: [] };
  const p = s.ok ? checkPolicy(d, state) : { ok: false, errors: [], approved: [] };
  return {
    pass: s.ok && g.ok && p.ok,
    value: d,
    checks: { schema: s.ok, grounding: g.ok, policy: p.ok },
    errors: [...s.errors, ...g.errors, ...p.errors],
    map: g.map,
    approved: p.approved,
  };
}

module.exports = { STATUSES, ACTIONS, CONFIDENCE, parseResponse, checkSchema, extractNumbers, checkGrounding, runChecks };
