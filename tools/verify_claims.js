// Checks our own claims against the raw evidence in this repo. For judges, and for AI reviewers.
//
//     node tools/verify_claims.js            check everything, print PASS / FAIL (nothing to install)
//     node tools/verify_claims.js --write    also rewrite PROOF.md, results/claims.json and README's key results
//     node tools/verify_claims.js --check    also fail if those files are out of date (GitHub Actions runs this)
//
// Results are recomputed from raw files (recorded answers, recorded MQTT traffic, timed trials),
// not copied from our KPI report. What a repo alone cannot prove is marked as such.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { runChecks } = require('../node-red/lib/validate');
const { ruleById, adviceNow } = require('../node-red/lib/rules');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const json = (f) => JSON.parse(read(f));
const files = (dir, ext) => fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith(ext)).map((f) => `${dir}/${f}`);
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// ---------------- helpers (tested in tests/js/verify_claims.test.js) ----------------
// Recorded MQTT traffic: was any fan command sent, or any locked fan switched, during a gas alert?
function fanDuringGas(messages) {
  let gas = false;
  let commands = 0;
  let switchedWhileLocked = 0;
  const last = {};
  for (const [, topic, p] of messages) {
    if (topic === 'vayumitra/building/active') gas = p.active.some((b) => b.type === 'building_gas_alert');
    if (topic.endsWith('/cmd/fan') && gas) commands += 1;
    if (topic.endsWith('/actuators')) {
      const before = last[topic];
      if (before && before.fan_locked && p.fan_locked && before.fan_on !== p.fan_on) switchedWhileLocked += 1;
      last[topic] = p;
    }
  }
  return { commands, switchedWhileLocked };
}

// Same rule as docs/PROMISE_LEDGER.md: kept = within 50 ppm, or within 15% of the promised change
function gradeAgrees(p) {
  const windowShare = p.window_open_s / (p.due_s - p.made_s);
  if (p.status === 'not_followed') return !p.needs_window_open || windowShare < 0.8;
  if (p.needs_window_open && !(windowShare >= 0.8)) return false;      // graded without a fair test
  const tolerance = Math.max(50, 0.15 * Math.abs(p.from_ppm - p.predicted_ppm));
  const kept = Math.abs(p.actual_ppm - p.predicted_ppm) <= Math.round(tolerance);
  return p.status === (kept ? 'kept' : 'broken');
}

// Runs all three checks again (format, numbers, safety policy) on one saved Gemini answer, for the room as it was then
function recheckAnswer(call) {
  const { events = [], now = {} } = call.context || {};
  const then = { co2_avg1: now.co2_ppm, heat_index_c: now.feels_like_c, outdoor_pm25: now.outdoor_pm25_ugm3, window_open: now.window_open };
  const activeEvents = events.map((e) => ({ ...e, advice: ruleById(e.type) && adviceNow(ruleById(e.type), then) }));
  return runChecks(call.response_text, call.facts, { activeEvents, fanOn: now.fan_on, windowOpen: now.window_open, fanLocked: now.fan_locked,
    hazardActive: events.some((e) => e.severity === 'critical'), question: (call.trigger || {}).kind === 'question',
    note: (call.context || {}).occupant_note }).pass;
}

// The two files this script writes itself may not exist yet on the first run
const WRITTEN_HERE = ['PROOF.md', path.join('results', 'claims.json')];
function brokenLinks(markdown, dir) {
  return [...markdown.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1])
    .filter((l) => !/^(https?:|mailto:|#)/.test(l))
    .filter((l) => {
      const file = path.join(dir, decodeURI(l.split('#')[0]));
      return !WRITTEN_HERE.includes(file) && !fs.existsSync(path.join(ROOT, file));
    });
}

function runJsTests() {
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files('tests/js', '.test.js')],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const count = (re) => (r.stdout.match(re) || []).length;
  const total = (key) => Number((r.stdout.match(new RegExp(`^# ${key} (\\d+)`, 'm')) || [])[1]);
  return { pass: total('pass'), fail: total('fail'), blocked: count(/^ok \d+ - blocked: /gm),
    scenarios: count(/^ok \d+ - scenario .* produces its expected events/gm) };
}

// ---------------- the claims ----------------
// level: how strong the proof is
const LEVELS = {
  recomputed: 'Recomputed now from raw files in the repo',
  measured: 'Measured earlier by our script; the raw data is saved, but repeating it needs the full stack',
  physical: 'Photos and a clip only; a repo cannot prove it',
};

function buildClaims() {
  const kpi = json('results/kpi.json');
  const stream = json('web-demo/stream.json').messages;
  const answers = files('recorded', '.json').flatMap((f) => json(f).calls);
  const red = json('tests/js/bad_responses.json');
  const tests = runJsTests();
  const claims = [];
  const add = (c) => claims.push(c);

  const rows = kpi.edge_anomaly_response.rows;
  const ms = rows.map((r) => r.latency_ms);
  const offline = rows.filter((r) => r.mode === 'broker DOWN');
  add({ id: 'gas-alarm', level: 'measured', key: true,
    claim: 'The gas alarm fires in under a second, with no AI and no network',
    result: `median ${Math.round(median(ms))} ms, slowest ${Math.max(...ms).toFixed(1)} ms, ${ms.filter((x) => x > 0).length} of ${rows.length} trials fired, ${offline.length} of them with the network down`,
    ok: rows.length >= 20 && ms.every((x) => x > 0 && x < 1000) && offline.length >= 5 && rows.every((r) => r.fan_switches === 0),
    evidence: ['results/kpi.json', 'edge/safety.py', 'tests/python/test_safety.py'],
    limit: 'Timed on the simulated gas sensor. The real ESP32 board runs the same rule in its own firmware (see esp32-board).' });

  const gas = fanDuringGas(stream);
  add({ id: 'fan-locked', level: 'recomputed', key: true,
    claim: 'During a gas alert no fan is switched, by the AI or by anything else',
    result: `${gas.commands} fan commands and ${gas.switchedWhileLocked} locked fans switched in ${stream.length.toLocaleString('en-US')} recorded messages`,
    ok: gas.commands === 0 && gas.switchedWhileLocked === 0,
    evidence: ['web-demo/stream.json', 'edge/actuators.py', 'node-red/lib/policy.js'],
    limit: 'Counted in one recorded 10-minute loop of the simulated building, which has two gas alerts.' });

  add({ id: 'red-team', level: 'recomputed', key: true,
    claim: 'Unsafe or invented AI answers are blocked',
    result: `${tests.blocked} of ${red.length} deliberately bad answers blocked`,
    ok: tests.blocked === red.length && red.length > 0,
    evidence: ['tests/js/bad_responses.json', 'tests/js/adversarial.test.js', 'node-red/lib/validate.js'],
    limit: 'We wrote the bad answers ourselves. The checks cover format, numbers and actions, not every word.' });

  const used = answers.filter((c) => !c.used_fallback);          // the rest were refused when asked and never shown
  const good = used.filter(recheckAnswer).length;
  const first = answers.filter((c) => c.attempts === 1 && !c.first_try_errors.length).length;
  add({ id: 'real-answers', level: 'recomputed', key: true,
    claim: 'Every Gemini answer we show passes the format, number and safety checks',
    result: `${good} of ${used.length} shown answers pass when checked again; of ${answers.length} answers asked for, ${first} passed on the first try and ${answers.length - used.length} ${answers.length - used.length === 1 ? 'was' : 'were'} refused (the rules answered instead)`,
    ok: good === used.length && used.length > 0,
    evidence: ['recorded', 'node-red/lib/validate.js'],
    limit: 'Each file has the full prompt, answer, model and time, but a repo cannot prove that Google sent it. The checks do not judge ordinary words (README, Honest notes).' });

  const notes = json('results/ai_vs_rules.json');
  const right = (side) => notes.filter((r) => r[side] && r[side].pass).length;
  add({ id: 'ai-vs-rules', level: 'recomputed', key: true,
    claim: 'The AI does something fixed rules cannot: it follows what people tell the room',
    result: `rooms with a typed note: rules alone ${right('rules')} of ${notes.length} right, VayuMitra with Gemini ${right('ai')} of ${notes.length} right`,
    ok: notes.every((r) => r.ai) && right('ai') > right('rules'),
    evidence: ['results/AI_VS_RULES.md', 'tests/note_cases.json', 'recorded/occupant_notes.json', 'tools/compare_ai.js'],
    limit: 'We wrote these cases to show this one ability, and asked each once. For routine events the rules alone often choose the same action.' });

  const n = files('scenarios', '.yaml').length;
  const rel = Object.values(kpi.per_scenario).filter((s) => s.relevance.pass).length;
  add({ id: 'right-cause', level: 'recomputed',
    claim: 'It detects the right events in every scenario (cooking, fire, LPG, smog, stale air...)',
    result: `${tests.scenarios} of ${n} scenarios give the expected events and nothing extra`,
    ok: tests.scenarios === n,
    evidence: ['tests/js/scenarios.test.js', 'tests/js/fixtures', 'node-red/lib/rules.js'],
    limit: 'We wrote both the scenarios and the rules. No outside test set yet.' });
  add({ id: 'right-advice', level: 'measured', key: true,
    claim: 'The AI names the right cause and gives the right advice',
    result: `${rel} of ${Object.keys(kpi.per_scenario).length} scenarios`,
    ok: rel === n,
    evidence: ['results/KPI_REPORT.md', 'docs/KPI_METHOD.md', 'edge/kpi.py'],
    limit: 'Scored by keywords and expected actions, not by independent people.' });

  const promises = stream.filter(([, t, p]) => t.endsWith('/ledger') && p.event === 'resolved').map(([, , p]) => p);
  const tested = promises.filter((p) => p.status !== 'not_followed');
  const broken = tested.filter((p) => p.status === 'broken');
  add({ id: 'promise-ledger', level: 'recomputed',
    claim: 'Fan and window advice becomes a forecast that is checked 10 minutes later, and misses are shown',
    result: `${promises.length} promises: ${tested.length - broken.length} kept, ${broken.length} broken and explained, ${promises.length - tested.length} could not be tested; all ${promises.length} verdicts agree when recomputed`,
    ok: tested.length > 0 && promises.every(gradeAgrees) && broken.length > 0 && broken.every((p) => p.diagnosis),
    evidence: ['web-demo/stream.json', 'node-red/lib/ledger.js', 'docs/PROMISE_LEDGER.md'],
    limit: 'A small sample, and the simulator uses the same physics as the forecast, so do not read it as real-world accuracy.' });

  const hidden = Math.round(100 * Number(read('scenarios/clogged_fan.yaml').match(/fan_efficiency:\s*([\d.]+)/)[1]));
  const measured = stream.map(([, , p]) => p.audit_fan_pct).find((x) => typeof x === 'number');
  const leaked = stream.some(([, , p]) => /fan_efficiency|hidden_truth/.test(JSON.stringify(p)));
  add({ id: 'air-audit', level: 'recomputed', key: true,
    claim: 'It finds a weak fan nobody told it about',
    result: `the simulated fan was secretly set to ${hidden}%; VayuMitra measured ${measured}%${leaked ? ' (BUT the secret appears in the messages it receives)' : ''}`,
    ok: Math.abs(hidden - measured) <= 5 && !leaked,
    evidence: ['scenarios/clogged_fan.yaml', 'edge/air_audit.py', 'web-demo/stream.json', 'docs/AIR_AUDIT.md'],
    limit: 'One simulated fan, not yet a real clogged one. We also check that the secret value never appears in the recorded messages.' });

  const load = json('results/load_test.json').levels.at(-1);
  add({ id: 'scale', level: 'measured',
    claim: 'One laptop handles the message rate of thousands of rooms',
    result: `the rate of ${load.equivalent_real_time_rooms.toLocaleString('en-US')} rooms, median event delay ${load.event_latency_ms.median} ms`,
    ok: load.equivalent_real_time_rooms >= 1000 && load.event_latency_ms.median < 1000,
    evidence: ['results/load_test.json', 'tools/load_test.py', 'docs/SCALING.md'],
    limit: `${load.rooms} simulated rooms played ${load.speed}x faster, not thousands of real devices.` });

  add({ id: 'esp32-board', level: 'physical',
    claim: 'The gas alarm also works on a real ESP32 board with a real gas sensor',
    result: 'photos, a clip and the firmware are here; its gas rule is unit-tested in GitHub Actions',
    ok: true,
    evidence: ['results/screenshots/hw_gas_test.gif', 'results/screenshots/hardware_board.png', 'firmware/esp32/vayumitra_node/gas_rule.h', 'tests/firmware/test_gas_rule.cpp'],
    limit: 'The 200 ms on the board was read from its serial log, which is not saved in this repo. CO₂ and PM2.5 are simulated even with the board.' });

  add({ id: 'tests', level: 'recomputed',
    claim: 'The logic is tested', result: `${tests.pass} JavaScript tests passed, ${tests.fail} failed (Python and firmware tests run in GitHub Actions)`,
    ok: tests.fail === 0 && tests.pass > 0,
    evidence: ['tests', '.github/workflows/tests.yml'], limit: 'These are our own tests.' });

  const docs = ['README.md', 'AGENTS.md', 'SETUP_WITH_AI.md', ...files('docs', '.md')];
  const bad = docs.flatMap((f) => brokenLinks(read(f), path.dirname(f)).map((l) => `${f}: ${l}`));
  const missing = claims.flatMap((c) => c.evidence).filter((f) => !fs.existsSync(path.join(ROOT, f)));
  add({ id: 'documents', level: 'recomputed',
    claim: 'Every file our documents point to exists', result: bad.length + missing.length ? `missing: ${[...bad, ...missing].join('; ')}` : `${docs.length} documents checked, no broken file links`,
    ok: !bad.length && !missing.length, evidence: ['README.md', 'docs'], limit: 'Web links are not checked.' });
  return claims;
}

// ---------------- files written from the results ----------------
const link = (f) => `[${f}](${f})`;
function proofMd(claims) {
  const rows = claims.map((c) => `| ${c.claim} | ${c.result} | ${c.level} | ${c.limit} | ${c.evidence.map(link).join('<br>')} |`);
  return `# Proof: every main claim, and how to check it

*Written by \`node tools/verify_claims.js --write\`. Do not edit by hand.*

Don't take our word for it. With Node 20 or newer, and nothing else to install:

\`\`\`
git clone https://github.com/NEXUS-888/vayumitra.git && cd vayumitra
node tools/verify_claims.js
\`\`\`

It recomputes the results from raw files and prints PASS or FAIL for each claim. GitHub Actions runs it on every push.
AI reviewers can read the same list as data in [results/claims.json](results/claims.json).

**How strong is each proof?**

${Object.entries(LEVELS).map(([k, t]) => `- **${k}**: ${t}.`).join('\n')}

| Claim | Result | Proof | What it does not show | Evidence |
|---|---|---|---|---|
${rows.join('\n')}

## What is simulated

All results above use **simulated sensors** (a physics model of a room, \`edge/room_model.py\`), except the ESP32 row.
The Gemini answers are saved from real API calls and replayed. More in the [README](README.md#what-is-real-and-what-is-simulated).
`;
}
const claimsJson = (claims) => `${JSON.stringify({ made_by: 'node tools/verify_claims.js --write', sensors: 'simulated, except the ESP32 board',
  levels: LEVELS, claims: claims.map(({ id, claim, result, ok, level, limit, evidence }) => ({ id, claim, result, ok, level, limit, evidence })) }, null, 2)}\n`;
function readmeWithResults(claims) {
  const [start, end] = ['<!-- KPI:START -->', '<!-- KPI:END -->'];
  const text = read('README.md');
  const table = ['', '| We claim | Result |', '|---|---|', ...claims.filter((c) => c.key).map((c) => `| ${c.claim} | ${c.result} |`), ''].join('\n');
  return text.slice(0, text.indexOf(start) + start.length) + table + text.slice(text.indexOf(end));
}

function main() {
  const claims = buildClaims();
  for (const c of claims) console.log(`${c.ok ? (c.level === 'physical' ? 'SEE ' : 'PASS') : 'FAIL'}  ${c.id.padEnd(15)} ${c.result}`);
  let failed = claims.filter((c) => !c.ok).length;
  const out = { 'PROOF.md': proofMd(claims), 'results/claims.json': claimsJson(claims), 'README.md': readmeWithResults(claims) };
  for (const [f, text] of Object.entries(out)) {
    if (process.argv.includes('--write')) fs.writeFileSync(path.join(ROOT, f), text);
    else if (process.argv.includes('--check') && (!fs.existsSync(path.join(ROOT, f)) || read(f) !== text)) {
      console.log(`FAIL  ${f} is out of date: run node tools/verify_claims.js --write`);
      failed += 1;
    }
  }
  console.log(failed ? `\n${failed} check(s) failed.` : '\nAll checks passed. "SEE" = photos and a clip, judge for yourself. Details and limits: PROOF.md');
  process.exitCode = failed ? 1 : 0;
}

module.exports = { fanDuringGas, gradeAgrees, recheckAnswer, brokenLinks };
if (require.main === module) main();
