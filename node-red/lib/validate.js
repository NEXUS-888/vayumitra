// Checks 1 and 2 of 3 on every AI answer (check 3, action policy, is in policy.js).
//   1. Schema:    valid JSON, required fields, allowed values, length limits, nothing extra.
//   2. Grounding: every number the AI writes must come from the context (fact sheet), a
//                 photo observation, or an action parameter. Invented numbers = fail.
//                 Returns a map number -> source, used by the UI to underline numbers.
const { checkPolicy } = require('./policy');

const STATUSES = ['GOOD', 'STUFFY', 'UNCOMFORTABLE', 'HAZARD', 'SENSOR_FAULT'];
const ACTIONS = ['fan_on', 'fan_off', 'advise_open_window', 'advise_close_window', 'advise_ac',
  'advise_leave_room', 'advise_check_sensor', 'advise_service_fan', 'no_action'];
const CONFIDENCE = ['low', 'medium', 'high'];
const TOP_KEYS = ['room_status', 'headline', 'explanation', 'photo_observations', 'actions', 'confidence'];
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
  for (const k of Object.keys(d)) if (!TOP_KEYS.includes(k)) errors.push(`unexpected field ${k}`);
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

// Words that contain digits but are names, not numbers: CO2, PM2.5, PM10, Rs/R0, ug/m3, ...
// Units with digits too: ug/m3, ugm3, µg/m³, m3, m³ (the 3 is not a number)
const NAME_PATTERNS = /\b(?:PM\s?2\.5|PM\s?10|CO2|H2O|Rs\/R0|R0|MQ-?2|SCD-?40|PMS-?5003|INMP-?441|ADS-?1115)\b|(?:[uµ]?g\s?\/?\s?m[3³]|\bm[3³]|CO₂)/gi;
const NUMBER = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;

function extractNumbers(text) {
  const cleaned = String(text || '').replace(NAME_PATTERNS, ' ');
  const out = [];
  for (const m of cleaned.matchAll(NUMBER)) {
    const plain = m[0].replace(/,/g, '');
    const decimals = plain.includes('.') ? plain.split('.')[1].length : 0;
    // The word right after the number ("30 min", "1086 ppm", "62%") tells which fact it is
    const after = cleaned.slice(m.index + m[0].length).match(/^\s*(%|°?\s?C\b|[a-z]+)/i);
    out.push({ text: m[0], value: Number(plain), decimals, unit: after ? after[1].replace(/[°\s]/g, '').toLowerCase() : '' });
  }
  return out;
}

// Which fact sources fit the unit written after a number
const UNIT_HINTS = [
  [/^(min|mins|minute|minutes)$/, /\bmin\b|minutes/i],
  [/^ppm$/, /ppm/i],
  [/^%$|^percent$/, /%/],
  [/^c$/, /\(C\b|\bC\)/],
  [/^dba$/, /dBA/i],
  [/^(people|persons|person|occupants)$/, /people/i],
];
function fitsUnit(source, unit) {
  const hint = UNIT_HINTS.find(([u]) => u.test(unit));
  return Boolean(hint && hint[1].test(source));
}

// Same number, or the same number rounded the way the AI wrote it. Signs are ignored
// ("falling 12 ppm/min" for a slope of -12).
function sameNumber(v, decimals, fact) {
  const f = Math.abs(fact);
  if (decimals === 0) return f === v || Math.round(f) === v;
  return Math.abs(f - v) <= 0.01 * f || Number(f.toFixed(decimals)) === v;
}

function checkGrounding(d, facts) {
  // The AI's own action settings come first: "fan for 30 min" is the fan duration, not a policy limit
  const allowed = [];
  for (const a of Array.isArray(d.actions) ? d.actions : []) {
    if (typeof a.duration_min === 'number') allowed.push({ value: a.duration_min, source: `action: ${a.type} duration (min)` });
    if (typeof a.setpoint_c === 'number') allowed.push({ value: a.setpoint_c, source: `action: ${a.type} setpoint (C)` });
  }
  allowed.push(...facts);
  const p = d.photo_observations || {};
  if (Number.isInteger(p.people_count)) allowed.push({ value: p.people_count, source: 'photo: people counted' });
  const texts = [['headline', d.headline], ['explanation', d.explanation],
    ...(Array.isArray(d.actions) ? d.actions.map((a, i) => [`action ${i + 1} reason`, a && a.reason]) : [])];
  const errors = [];
  const map = [];
  for (const [where, text] of texts) {
    for (const n of extractNumbers(text)) {
      // Prefer an exact match (10 -> 'forecast horizon 10') over a rounded one (10 -> 'gas 9.9'),
      // and among equal values the one whose unit fits ("30 min" -> fan duration, not 30 m3 room)
      const exact = allowed.filter((f) => typeof f.value === 'number' && Math.abs(f.value) === n.value);
      const close = allowed.filter((f) => typeof f.value === 'number' && sameNumber(n.value, n.decimals, f.value));
      const hit = exact.find((f) => fitsUnit(f.source, n.unit)) || exact[0]
        || close.find((f) => fitsUnit(f.source, n.unit)) || close[0];
      if (hit) map.push({ where, text: n.text, value: n.value, source: hit.source });
      else errors.push(`${where}: the number ${n.text} is not in the context (do not invent or calculate numbers)`);
    }
  }
  return { ok: errors.length === 0, errors, map };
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
