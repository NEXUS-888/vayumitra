// Check 2 of 3: are the numbers true?
//   a. Every number the AI writes must be in the fact sheet (context.js), be one of its own action
//      settings, or be what it counted in the photo. Numbers written as words count too.
//   b. The unit must fit: "4 ppm" is wrong when 4 is the number of people.
//   c. "CO2 is N" must be the reading now, not a limit or a forecast.
//   d. "down to N" must be lower than now, "rise to N" must be higher.
//   e. "the promise was broken" only when the ledger says so.
// Returns a map number -> source; the pages use it to underline numbers.
// What it cannot do: judge ordinary words. "The air smells fresh" is not checked.

// ---------------- numbers in a text ----------------
const UGM3 = /[uµμ]?g\s?\/?\s?m[3³]/gi;
// Names with digits in them are not numbers: CO2, PM2.5, Rs/R0. "per 10 min" is part of a unit.
const NAMES = /\b(?:PM\s?2\.?5|PM\s?10|CO2|H2O|Rs\/R0|R0|MQ-?2|SCD-?40|PMS-?5003|INMP-?441|ADS-?1115)\b|\bm[3³]|CO₂|per 10 min(?:utes?)?\b/gi;
const NUMBER = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;

const ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const WORD = `(?:${[...ONES, ...Object.keys(TENS), 'hundred', 'thousand'].join('|')})`;
const WORD_NUMBER = new RegExp(`\\b${WORD}(?:(?:[ -]|\\sand\\s)${WORD})*\\b`, 'gi');
function wordsToNumber(words) {
  let total = 0;
  let part = 0;
  for (const w of words.toLowerCase().split(/[\s-]+/)) {
    if (w === 'thousand') { total += (part || 1) * 1000; part = 0; }
    else if (w === 'hundred') part = (part || 1) * 100;
    else if (w !== 'and') part += TENS[w] || ONES.indexOf(w);
  }
  return total + part;
}

// The unit written after a number
const TEXT_UNITS = [
  [/^\s*ppm\s?(?:\/|per )\s?min/i, 'ppm/min'],
  [/^\s*ppm\b/i, 'ppm'],
  [/^\s*UGM\s?(?:\/|per )\s?min/, 'ugm3/min'],
  [/^\s*UGM\b/, 'ugm3'],
  [/^\s*(?:%|percent\b)/i, '%'],
  [/^\s*(?:°\s?C\b|C\b|degrees?\b)/, 'C'],
  [/^[\s-]*(?:mins?|minutes?)\b/i, 'min'],
  [/^\s*(?:hours?|seconds?|secs?|days?)\b/i, 'other time'],
  [/^\s*dBA?\b/i, 'dBA'],
  [/^\s*(?:more |other |extra )?(?:people|persons?|occupants?|students?|adults?|children)\b/i, 'people'],
  [/^\s*air changes\b/i, 'air changes'],
];
const unitIn = (after) => (TEXT_UNITS.find(([re]) => re.test(after)) || [null, ''])[1];

function extractNumbers(text) {
  const blank = (m) => ' '.repeat(m.length);                     // keeps positions the same
  const clean = String(text || '').replace(UGM3, (m) => 'UGM'.padEnd(m.length)).replace(NAMES, blank);
  const out = [];
  for (const m of clean.matchAll(NUMBER)) {
    const plain = m[0].replace(/,/g, '');
    out.push({ text: m[0], at: m.index, value: Number(plain), decimals: (plain.split('.')[1] || '').length, unit: unitIn(clean.slice(m.index + m[0].length)) });
  }
  // "six occupants", "nine hundred people". A lone word without a unit ("the two of you") is just a word.
  for (const m of clean.matchAll(WORD_NUMBER)) {
    const unit = unitIn(clean.slice(m.index + m[0].length));
    const value = wordsToNumber(m[0]);
    if (value !== 1 && (unit || /hundred|thousand/i.test(m[0])) && !/\d\s*$/.test(clean.slice(0, m.index))) {
      out.push({ text: m[0], at: m.index, value, decimals: 0, unit });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

// ---------------- facts ----------------
// The unit of a fact, read from its name in the fact sheet. First match wins.
const FACT_UNITS = [
  [/your note/, 'any'],
  [/ppm\/min|co2 slope/, 'ppm/min'],
  [/ppm|co2 avg/, 'ppm'],
  [/\(c per|temp slope/, 'C per 10 min'],
  [/\(per min\)|pm25 slope/, 'ugm3/min'],
  [/ug\/m3|ugm3|pm25|pm10/, 'ugm3'],
  [/setpoint|\(c\)|temp c|temp avg|dew point|heat index/, 'C'],
  [/noise|dba/, 'dBA'],
  [/people|occ co2|occupan|faces/, 'people'],
  [/%|pct|rh avg|rh slope/, '%'],
  [/air changes|\bach\b/, 'air changes'],
  [/\(min\)|minutes|fan on min/, 'min'],
];
const unitOfFact = (source) => (FACT_UNITS.find(([re]) => re.test(source.toLowerCase())) || [null, 'none'])[1];
const unitFits = (unit, source) => !unit || ['any', unit].includes(unitOfFact(source));

// Same number, or the same number rounded the way the AI wrote it. Signs are ignored
// ("falling 12 ppm/min" for a slope of -12).
function sameNumber(v, decimals, fact) {
  const f = Math.abs(fact);
  if (decimals === 0) return f === v || Math.round(f) === v;
  return Math.abs(f - v) <= 0.01 * f || Number(f.toFixed(decimals)) === v;
}

// ---------------- sentences that say more than a number ----------------
const N = '([\\d,]+(?:\\.\\d+)?)';
const FILLER = '(?:now |currently |already |still |only |very |high |low |at |about |around |nearly )*';
// "CO2 is 1,380 ppm" is about now. "... in 10 min" is about later, so it is left alone.
const IS_NOW = [
  [new RegExp(`\\bCO(?:2|₂)(?: levels?)? (?:is|are|has reached|stands at|at) ${FILLER}${N}\\s*ppm(?!\\s*(?:/|per|in \\d))`, 'gi'), /CO2 now|co2 avg/, 'CO2'],
  [new RegExp(`\\bPM2\\.?5(?: levels?)? (?:is|are|has reached|has risen to|at) ${FILLER}${N}\\s*(?:[uµμ]?g)(?!.{0,8} in \\d)`, 'gi'), /PM2\.5 (?:now|outdoors)|pm25 avg/, 'PM2.5'],
];
const DOWN = new RegExp(`\\b(?:lowers?|lowering|reduces?|reducing|drops?|falls?|decreases?|cuts?|down)\\b[^.;]{0,40}?\\bto (?:about |around |near |roughly |just )*${N}\\s*(ppm|[uµμ]?g)`, 'gi');
const UP = new RegExp(`\\b(?:rises?|climbs?|increases?|go up|goes up)\\b[^.;]{0,40}?\\bto (?:about |around |near |roughly |just )*${N}\\s*(ppm|[uµμ]?g)`, 'gi');
const BROKEN = /\bpromise\b[^.;]{0,30}\b(?:broken|broke|failed)\b/i;

function checkMeaning(text, facts) {
  const errors = [];
  const value = (s) => Number(s.replace(/,/g, ''));
  for (const [re, source, name] of IS_NOW) {
    const now = facts.filter((f) => source.test(f.source));
    for (const m of text.matchAll(re)) {
      if (now.length && !now.some((f) => sameNumber(value(m[1]), 0, f.value) || f.value === value(m[1]))) errors.push(`"${m[0]}" is not the ${name} reading now`);
    }
  }
  const nowOf = (unit) => facts.find((f) => (/ppm/i.test(unit) ? /CO2 now/ : /PM2\.5 now/).test(f.source));
  for (const [re, wrong, word] of [[DOWN, (n, now) => n > now + 0.5, 'higher'], [UP, (n, now) => n < now - 0.5, 'lower']]) {
    for (const m of text.matchAll(re)) {
      const now = nowOf(m[2]);
      if (now && wrong(value(m[1]), now.value)) errors.push(`"${m[0]}" is the wrong direction: ${m[1]} is ${word} than now (${now.value})`);
    }
  }
  const promise = facts.find((f) => f.source === 'last promise: status');
  if (promise && promise.status !== 'broken' && BROKEN.test(text)) errors.push(`the last promise was "${promise.status}", not broken`);
  return errors;
}

// ---------------- the check ----------------
function checkGrounding(d, facts) {
  // The AI's own action settings come first: "fan for 30 min" is the fan duration, not a policy limit
  const allowed = [];
  for (const a of Array.isArray(d.actions) ? d.actions : []) {
    if (typeof a.duration_min === 'number') allowed.push({ value: a.duration_min, source: `action: ${a.type} duration (min)` });
    if (typeof a.setpoint_c === 'number') allowed.push({ value: a.setpoint_c, source: `action: ${a.type} setpoint (C)` });
  }
  allowed.push(...facts.filter((f) => typeof f.value === 'number'));
  const p = d.photo_observations || {};
  // a stock photo says nothing about this room, so its head count is no fact
  const stock = facts.some((f) => f.source === 'photo: stock');
  if (Number.isInteger(p.people_count) && !stock) allowed.push({ value: p.people_count, source: 'photo: people counted' });
  const texts = [['headline', d.headline], ['explanation', d.explanation],
    ...(Array.isArray(d.actions) ? d.actions.map((a, i) => [`action ${i + 1} reason`, a && a.reason]) : [])];
  const errors = [];
  const map = [];
  for (const [where, text] of texts) {
    for (const n of extractNumbers(text)) {
      // Prefer an exact match (10 -> 'forecast horizon 10') over a rounded one (10 -> 'gas 9.9')
      const same = allowed.filter((f) => sameNumber(n.value, n.decimals, f.value));
      const fits = same.filter((f) => unitFits(n.unit, f.source));
      const hit = fits.find((f) => Math.abs(f.value) === n.value) || fits[0];
      if (hit) map.push({ where, text: n.text, value: n.value, source: hit.source });
      else if (same.length) errors.push(`${where}: ${n.text} is not a value in ${n.unit}; it is "${same[0].source}"`);
      else errors.push(`${where}: the number ${n.text} is not in the context (do not invent or calculate numbers)`);
    }
    errors.push(...checkMeaning(String(text || ''), facts).map((e) => `${where}: ${e}`));
  }
  return { ok: errors.length === 0, errors, map };
}

module.exports = { extractNumbers, checkGrounding, unitOfFact };
