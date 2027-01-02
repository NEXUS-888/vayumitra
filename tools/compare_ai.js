// What does the AI add? The same rooms, answered twice: by our fixed rules alone and by Gemini.
//
//     node tools/compare_ai.js                          grade the saved answers, write results/AI_VS_RULES.md
//     node --env-file=.env tools/compare_ai.js --record ask Gemini for cases that have no saved answer yet
//                                                       (stop Node-RED first: both use the same quota file)
//
// Cases and pass rules: tests/note_cases.json. Both sides go through the same rules, limits and checks
// (node-red/lib), and the same grading. --record obeys the free-tier quota guard and stops when it says wait.
const fs = require('fs');
const path = require('path');
const { createEngine } = require('../node-red/lib/correlate');
const { decide } = require('../node-red/lib/pipeline');
const { createStore } = require('../node-red/lib/replay');
const { createQuota, modelsFromEnv } = require('../node-red/lib/quota');
const { ruleById } = require('../node-red/lib/rules');
const { parseResponse } = require('../node-red/lib/validate');
const { fallbackDecision } = require('../node-red/lib/fallback');
const { callGemini } = require('../node-red/lib/gemini');

const ROOT = path.join(__dirname, '..');
const { cases } = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests/note_cases.json'), 'utf8'));
const store = createStore(path.join(ROOT, 'recorded'));
const SET = 'occupant_notes';                       // recorded/occupant_notes.json

// What the sensors say. Every room starts from the same calm readings.
const CALM = { room: 'room1', scenario: SET, co2_avg1: 650, co2_slope: 0, temp_avg1: 25, temp_slope: 0, rh_avg1: 50, rh_slope: 0,
  pm25_avg1: 25, pm25_slope: 0, pm10_avg1: 35, outdoor_pm25: 25, gas_rs_r0: 9.8, gas_slope: 0, heat_index_c: 25, dew_point_c: 14,
  occ_co2: 3, occ_settling: false, occ_voice: 'present', noise_avg5: 45, window_open: false, fan_on: false, fan_ach: 4,
  fault_flatline: [], fault_jump: [] };
const STALE = { co2_avg1: 1420, co2_slope: 38, rh_slope: 1.2, temp_slope: 0.6, occ_co2: 5 };
const ROOMS = {
  stale: { says: 'Stale air, clean air outside', f: STALE },
  some_smog: { says: 'Very stale air, some smog outside', f: { ...STALE, co2_avg1: 1720, outdoor_pm25: 95, pm25_avg1: 40 } },
  severe_smog: { says: 'Stale air, severe smog outside', f: { ...STALE, outdoor_pm25: 320, pm25_avg1: 60 } },
  hot: { says: 'Hot room, fresh air fine', f: { temp_avg1: 32.4, heat_index_c: 35.2, temp_slope: 0.6, rh_avg1: 52 } },
};

// The real rule engine finds the events (it needs a few minutes of readings, like in a real room)
function situation(room) {
  const engine = createEngine();
  const t0 = Date.parse('2026-12-30T10:00:00Z');
  let features;
  for (let s = 0; s <= 300; s += 5) {
    features = { ...CALM, ...ROOMS[room].f, ts: new Date(t0 + s * 1000).toISOString() };
    engine.onFeatures(features);
  }
  return { features, events: engine.active(), nowS: t0 / 1000 + 300 };
}

function grade(c, decision) {
  const types = decision.actions.map((a) => a.type);
  const ac = decision.actions.find((a) => a.type === 'advise_ac');
  const wrong = [
    ...(c.must || []).filter((a) => !types.includes(a)).map((a) => `missing ${a}`),
    ...(c.must_any && !c.must_any.some((a) => types.includes(a)) ? [`none of ${c.must_any.join(', ')}`] : []),
    ...c.must_not.filter((a) => types.includes(a)).map((a) => `should not ${a}`),
    ...(c.min_setpoint_c && ac && ac.setpoint_c < c.min_setpoint_c ? [`AC at ${ac.setpoint_c} C, asked for ${c.min_setpoint_c}`] : []),
  ];
  return { pass: !wrong.length, wrong };
}

const answer = (c, mode, extra = {}) => {
  const { features, events, nowS } = situation(c.room);
  return decide({ kind: 'note', note: c.note, changes: [] }, { mode, scenario: SET, keyOverride: c.id, features, events, nowS, note: c.note,
    room: { fanOn: false, fanLocked: false, lastHour: {} }, store, ...extra });
};

async function record() {
  const file = path.join(ROOT, 'node-red', 'quota.json');
  const quota = createQuota({ models: modelsFromEnv((k) => process.env[k]), store: {
    load: () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; } },
    save: (o) => fs.writeFileSync(file, JSON.stringify(o, null, 1)) } });
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('No GEMINI_API_KEY (use node --env-file=.env ...)');
  for (const c of cases.filter((x) => !store.find(SET, x.id))) {
    const out = await answer(c, 'record', { quota, gemini: (model, body) => callGemini({ apiKey, model, body }) });
    if (!store.find(SET, c.id)) { console.log(`${c.id}: no answer (${out.audit.fallback_reason}). Run again later.`); return; }
    console.log(`${c.id}: ${out.source} ${out.model}, ${out.audit.retries} retries`);
  }
}

async function compare() {
  const rows = [];
  for (const c of cases) {
    const rules = await answer(c, 'off');
    const saved = store.find(SET, c.id);
    const ai = saved ? await answer(c, 'replay') : null;
    rows.push({ id: c.id, room: ROOMS[c.room].says, note: c.note, why: c.why,
      rules: { actions: rules.decision.actions, ...grade(c, rules.decision) },
      ai: ai && { source: ai.source, model: saved.model, attempts: saved.attempts, headline: ai.decision.headline, explanation: ai.decision.explanation,
        actions: ai.decision.actions, ...grade(c, ai.decision) } });
  }
  return rows;
}

const show = (actions) => actions.map((a) => a.type.replace(/^advise_/, '').replace(/_/g, ' ')
  + (a.duration_min ? ` ${a.duration_min} min` : '') + (a.setpoint_c ? ` ${a.setpoint_c} °C` : '')).join(', ');
const cell = (s) => (!s ? 'not recorded yet' : `${s.pass ? '✓' : '✗'} ${show(s.actions)}${s.source === 'fallback' ? ' (Gemini\'s answer was refused by the checks, so the rules answered)' : ''}${s.pass ? '' : ` (${s.wrong.join('; ').replace(/advise_/g, '').replace(/_/g, ' ')})`}`);
const refused = (rows) => rows.filter((r) => r.ai && r.ai.source === 'fallback').length;
function report(rows, routine) {
  const n = (side) => rows.filter((r) => r[side] && r[side].pass).length;
  return `# What the AI adds: the same rooms with and without it

*Written by \`node tools/compare_ai.js\` from saved real Gemini answers. Do not edit by hand.*

Fixed rules see sensor values. They cannot read what people tell the room. Here the sensors say the same thing and only
the typed note differs. The rules, limits and checks are the same on both sides.

**Right answers: rules alone ${n('rules')} of ${rows.length}, VayuMitra with Gemini ${n('ai')} of ${rows.length}**${refused(rows) ? `
(in ${refused(rows)} of them Gemini's own answer was refused by our checks and the rules answered instead)` : ''}.

| The room | The note | Rules alone | VayuMitra with Gemini | Why |
|---|---|---|---|---|
${rows.map((r) => `| ${r.room} | ${r.note} | ${cell(r.rules)} | ${cell(r.ai)} | ${r.why} |`).join('\n')}

## What Gemini wrote

${rows.filter((r) => r.ai).map((r) => `- **${r.note}** ${r.ai.source === 'replay' ? `*${r.ai.headline}.* ${r.ai.explanation} (${r.ai.model})` : 'Gemini\'s answer failed the checks, so the rules answered.'}`).join('\n')}

## How to read this

- These are ${rows.length} cases that we wrote ourselves, to show the one thing rules cannot do. It is not a score for the whole system.
- The pass rules (\`tests/note_cases.json\`) were written before the first answer was recorded and also grade the rules-only answer.
- Each case was asked once. An answer that fails the checks gets one retry if the free quota allows it, like in the real system.
- Our very first try failed the first case: asked for quiet, Gemini chose "no action" at 1,420 ppm
  (\`results/ai_vs_rules_first_try.json\`). We then made a general change (policy.js refuses "no action" while a problem has a fix
  nobody started, and the prompt says so) and asked every case fresh.
- The second round got 7 of 8 (\`results/ai_vs_rules_second_try.json\`): told the fan was loud, Gemini still chose the fan. Now it must
  first list the actions a note rules out, and code holds it to that list. The answers above are the third round, all asked fresh.
  We improved the system on these same cases, so new notes may do worse.
- For routine events (one problem, no note) rules alone are often enough. In ${routine.total} recorded answers from our scenarios Gemini
  chose exactly the same actions as the rules in ${routine.same}. There the AI mostly explains and answers questions.
`;
}

// The recorded scenario answers: how often did Gemini simply choose what the rules would have chosen?
function routineAnswers() {
  const kinds = (d) => d.actions.map((a) => a.type).sort().join();
  const calls = fs.readdirSync(path.join(ROOT, 'recorded')).filter((f) => f.endsWith('.json') && f !== `${SET}.json`)
    .flatMap((f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'recorded', f), 'utf8')).calls).filter((c) => !c.used_fallback);
  const same = calls.filter((c) => {
    const events = c.context.events.map((e) => ({ ...e, summary: '', advice: ruleById(e.type).advice }));
    const now = c.context.now;
    return kinds(parseResponse(c.response_text).value) === kinds(fallbackDecision({ batch: c.trigger, events, windowOpen: now.window_open, fanOn: now.fan_on }));
  }).length;
  return { total: calls.length, same };
}

module.exports = { cases, situation, grade, compare, report, ROOMS };
if (require.main === module) {
  (async () => {
    if (process.argv.includes('--record')) await record();
    const rows = await compare();
    fs.writeFileSync(path.join(ROOT, 'results/ai_vs_rules.json'), `${JSON.stringify(rows, null, 2)}\n`);
    fs.writeFileSync(path.join(ROOT, 'results/AI_VS_RULES.md'), report(rows, routineAnswers()));
    for (const r of rows) console.log(`${r.id.padEnd(18)} rules ${cell(r.rules).padEnd(60)} AI ${cell(r.ai)}`);
  })().catch((e) => { console.error(e.message); process.exitCode = 1; });
}
