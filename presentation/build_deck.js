// Builds presentation/VayuMitra_Round2.pptx.
// Every number comes from results/kpi.json (written by `python -m edge.kpi`); nothing is typed by hand.
//   cd presentation && npm install && node build_deck.js
const fs = require('fs');
const path = require('path');
const pptxgen = require('pptxgenjs');

const ROOT = path.join(__dirname, '..');
const K = JSON.parse(fs.readFileSync(path.join(ROOT, 'results', 'kpi.json'), 'utf8'));
const SHOTS = path.join(ROOT, 'results', 'screenshots');
const OUT = path.join(__dirname, 'VayuMitra_Round2.pptx');
const REPO = process.env.REPO_URL || 'github.com/NEXUS-888/vayumitra';

const COL = {
  ink: '1D2A2C', teal: '1F6F6A', tealPale: 'E8F2F0', amber: 'B7791F', red: 'B42318', green: '2F7D4F',
  grey: '5F6B6C', line: 'D9E3E1', white: 'FFFFFF', paleRed: 'FBEAE8', paleAmber: 'FBF1E2',
};
const FONT_HEAD = 'Calibri';
const FONT_BODY = 'Calibri';

const e = K.edge_anomaly_response;
const s = K.structured_output_integrity;
const rel = K.contextual_relevance;
const ev = K.event_accuracy;
const pl = K.promise_ledger;
const pv = K.privacy;
const dr = K.data_reduction;
const lat = K.ai_latency;
const rt = K.tests.red_team;
const aa = K.air_audit || { hidden_faults: [], false_weak_fan_scenarios: [] };
const hf = aa.hidden_faults[0] || {};
// Building recording, load test and broker access-rule check (each written by its own command)
const readResult = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, 'results', name), 'utf8'));
const B = readResult('building_kpi.json');          // python -m edge.record_building
const LT = readResult('load_test.json');            // python tools/load_test.py
const TOP = LT.levels[LT.levels.length - 1];
const ACL = readResult('mqtt_acl.json');            // python tools/check_mqtt_acl.py
const AVR = readResult('ai_vs_rules.json');         // node tools/compare_ai.js
const DEMO_URL = 'nexus-888.github.io/vayumitra';
// Demo video link (set VIDEO_URL when rebuilding once the video is uploaded; left off the slide until then)
const VIDEO_URL = process.env.VIDEO_URL || '';
const fmt = (x, d = 0) => (x === null || x === undefined ? 'n/a'
  : Number(x).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));

// PNG size from its header (so images keep their aspect ratio)
function pngSize(file) {
  const b = fs.readFileSync(file);
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}
function image(slide, name, x, y, maxW, maxH, opts = {}) {
  const file = path.join(SHOTS, name);
  if (!fs.existsSync(file)) { console.warn(`missing screenshot ${name}`); return; }
  const { w, h } = pngSize(file);
  const scale = Math.min(maxW / w, maxH / h);
  const iw = w * scale; const ih = h * scale;
  slide.addImage({ path: file, x: x + (maxW - iw) / 2, y: y + (maxH - ih) / 2, w: iw, h: ih,
    rounding: false, altText: opts.alt || name, objectName: opts.name || name });
}

const pres = new pptxgen();
pres.layout = 'LAYOUT_WIDE';            // 13.33 x 7.5 in
pres.title = 'VayuMitra: Round 2';
pres.author = 'Team Node Ninjas';
pres.company = 'SIC Hackathon 2026';
pres.theme = { headFontFace: FONT_HEAD, bodyFontFace: FONT_BODY };

// ---------- layouts ----------
pres.defineSlideMaster({
  title: 'DARK',
  background: { color: COL.ink },
  objects: [{ placeholder: { options: { name: 'title', type: 'title', x: 0.8, y: 2.0, w: 11.7, h: 1.4, fontSize: 54, bold: true, color: COL.white, fontFace: FONT_HEAD }, text: '' } }],
});
pres.defineSlideMaster({
  title: 'CONTENT',
  background: { color: COL.white },
  margin: [0.4, 0.6, 0.5, 0.6],
  objects: [
    { placeholder: { options: { name: 'title', type: 'title', x: 0.6, y: 0.35, w: 12.1, h: 0.85, fontSize: 34, bold: true, color: COL.ink, fontFace: FONT_HEAD, valign: 'middle', margin: 0 }, text: '' } },
    { text: { text: 'VayuMitra · SIC Hackathon 2026 · Team Node Ninjas · sensor data simulated, AI answers real',
      options: { x: 0.6, y: 7.05, w: 10, h: 0.3, fontSize: 10, color: COL.grey, fontFace: FONT_BODY, margin: 0 } } },
  ],
  slideNumber: { x: 12.3, y: 7.05, w: 0.5, h: 0.3, fontSize: 10, color: COL.grey, fontFace: FONT_BODY, align: 'right' },
});

let n = 0;
function content(title, notes) {
  const slide = pres.addSlide({ masterName: 'CONTENT' });
  slide.addText(title, { placeholder: 'title' });
  if (notes) slide.addNotes(notes);
  n += 1;
  return slide;
}
const txt = (slide, text, o) => slide.addText(text, { isTextBox: true, fontFace: FONT_BODY, color: COL.ink, margin: 0, valign: 'top', ...o });

// Motif: rounded card with a numbered teal circle
function card(slide, x, y, w, h, { num, title, body, fill = COL.tealPale, titleColor = COL.ink, name, bodySize = 14 }) {
  slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h, fill: { color: fill }, line: { color: fill }, rectRadius: 0.12, objectName: name || `card ${title}` });
  let tx = x + 0.3;
  if (num !== undefined) {
    slide.addShape(pres.shapes.OVAL, { x: x + 0.3, y: y + 0.3, w: 0.5, h: 0.5, fill: { color: COL.teal }, line: { color: COL.teal } });
    txt(slide, String(num), { x: x + 0.3, y: y + 0.3, w: 0.5, h: 0.5, fontSize: 16, bold: true, color: COL.white, align: 'center', valign: 'middle' });
    tx = x + 0.95;
  }
  txt(slide, title, { x: tx, y: y + 0.28, w: x + w - tx - 0.25, h: 0.6, fontSize: 18, bold: true, color: titleColor, valign: 'middle' });
  if (body) txt(slide, body, { x: x + 0.3, y: y + 0.98, w: w - 0.6, h: h - 1.15, fontSize: bodySize, color: COL.ink });
}
function stat(slide, x, y, w, big, label, color = COL.teal, size = 48) {
  const h = size / 48;
  txt(slide, big, { x, y, w, h, fontSize: size, bold: true, color, fontFace: FONT_HEAD });
  txt(slide, label, { x, y: y + h, w, h: 0.7, fontSize: 13, color: COL.grey });
}
// Numbered step: circle, title on the first line, a short description under it (never overlapping)
function step(slide, x, y, w, h, num, title, body) {
  slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h, fill: { color: COL.tealPale }, line: { color: COL.tealPale }, rectRadius: 0.12, objectName: `step ${title}` });
  slide.addShape(pres.shapes.OVAL, { x: x + 0.25, y: y + (h - 0.5) / 2, w: 0.5, h: 0.5, fill: { color: COL.teal }, line: { color: COL.teal } });
  txt(slide, String(num), { x: x + 0.25, y: y + (h - 0.5) / 2, w: 0.5, h: 0.5, fontSize: 16, bold: true, color: COL.white, align: 'center', valign: 'middle' });
  txt(slide, title, { x: x + 0.95, y: y + 0.1, w: w - 1.15, h: 0.4, fontSize: 16, bold: true, valign: 'middle' });
  txt(slide, body, { x: x + 0.95, y: y + 0.5, w: w - 1.15, h: h - 0.58, fontSize: 12, color: COL.grey });
}
function arrow(slide, x1, y1, x2, y2) {
  slide.addShape(pres.shapes.LINE, { x: x1, y: y1, w: x2 - x1, h: y2 - y1, line: { color: COL.grey, width: 1.5, endArrowType: 'triangle' } });
}

// ===== 1. Title =====
{
  const slide = pres.addSlide({ masterName: 'DARK' });
  slide.addText('VayuMitra', { placeholder: 'title' });
  n += 1;
  txt(slide, 'A GenAI indoor climate and safety copilot that checks its own work', { x: 0.8, y: 3.4, w: 11.7, h: 0.6, fontSize: 24, color: 'CFE3E0' });
  txt(slide, 'Fixed rules handle safety and routine cases. The AI handles conflicts and people’s needs, and every answer is checked.', { x: 0.8, y: 4.1, w: 11.9, h: 0.5, fontSize: 17, italic: true, color: COL.white });
  txt(slide, 'And every action is a promise: VayuMitra keeps its promises, and tells you when it can\'t.', { x: 0.8, y: 4.6, w: 11.7, h: 0.5, fontSize: 18, italic: true, color: 'E9C27A' });
  txt(slide, `Team Node Ninjas: Ankitha Jade · Sindhu G V · Vishal Gowda B\nSIC Hackathon 2026 · Problem 2 · ${REPO}`, { x: 0.8, y: 5.9, w: 11.7, h: 0.8, fontSize: 14, color: 'CFE3E0' });
  slide.addNotes('VayuMitra means air friend. Three ideas: a safety path the AI cannot touch, an AI whose every answer is checked, and a Promise Ledger that grades every action against a physics forecast.');
}

// ===== 2. Problem =====
{
  const slide = content('A room can pass every limit and still be unsafe', 'Problems with today\'s approach: single-value rules, no explanation, and AI chatbots that invent numbers and never check their advice.');
  card(slide, 0.6, 1.5, 3.9, 3.4, { num: 1, title: 'One value at a time', body: 'Fixed rules check CO₂ OR gas OR heat. The same gas reading can mean cooking, a fire or an LPG leak, and those need opposite actions.', bodySize: 18 });
  card(slide, 4.72, 1.5, 3.9, 3.4, { num: 2, title: 'No explanation', body: 'A red light says "bad air" but not why, what to do, or whether the fan, the window or the AC is the right fix.', bodySize: 18 });
  card(slide, 8.84, 1.5, 3.9, 3.4, { num: 3, title: 'Chatbots guess', body: 'Cloud LLMs are slow for emergencies, can state numbers that were never measured, and nobody checks whether their advice worked.', bodySize: 18, fill: COL.paleAmber });
  txt(slide, 'A room needs a copilot that combines sensors, explains itself, and is checked against reality.', { x: 0.6, y: 5.3, w: 12.1, h: 0.9, fontSize: 22, bold: true, color: COL.teal, align: 'center', valign: 'middle' });
}

// ===== 3. Core idea =====
{
  const slide = content('Our idea in three rules', 'Edge handles life safety alone. Rules detect and set limits. Gemini weighs conflicts, follows what people ask for and explains. Every answer passes three checks, and every action is recorded as a promise.');
  card(slide, 0.6, 1.5, 3.9, 3.4, { num: 1, title: 'Rules where lives are at stake', body: 'The gas alarm runs on the edge device, in about 200 ms, with the network down. It locks the fan: switching electrics in an LPG leak can spark.', fill: COL.paleRed, bodySize: 18 });
  card(slide, 4.72, 1.5, 3.9, 3.4, { num: 2, title: 'AI where rules get stuck', body: 'Stale air inside but smog outside? An exam, so no loud fan? Rules find the events and set the limits; Gemini weighs them, follows the note people typed, and explains.', bodySize: 18 });
  card(slide, 8.84, 1.5, 3.9, 3.4, { num: 3, title: 'Every answer checked, every action a promise', body: 'Schema, grounding (every number traced to a reading) and safety policy. Each action carries a physics forecast that is checked 10 minutes later.', bodySize: 18 });
  txt(slide, 'Fixed rules handle safety and routine cases. The AI handles conflicts and people’s needs, and every answer is checked.', { x: 0.6, y: 5.3, w: 12.1, h: 0.9, fontSize: 22, bold: true, color: COL.teal, align: 'center', valign: 'middle' });
}

// ===== 4. Architecture =====
{
  const slide = content('Architecture: edge + private MING stack + Gemini', 'One edge device per room (Round 2: Python with simulated sensors, 3 rooms in the demo; finale: an ESP32 sensor node per room and a Raspberry Pi 4 hub). Mosquitto, Node-RED, Telegraf, InfluxDB and Grafana run in Docker with one command. Gemini Flash behind a quota guard.');
  const box = (x, y, w, h, title, body, fill) => {
    slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h, fill: { color: fill }, line: { color: fill }, rectRadius: 0.1 });
    txt(slide, title, { x: x + 0.2, y: y + 0.15, w: w - 0.4, h: 0.45, fontSize: 16, bold: true });
    txt(slide, body, { x: x + 0.2, y: y + 0.65, w: w - 0.4, h: h - 0.8, fontSize: 13, color: COL.ink });
  };
  box(0.6, 1.55, 3.6, 4.6, 'Edge (one per room)', 'Today: Python, simulated · finale: ESP32\n\nPhysics room model → simulated CO₂, dust, gas, sound, temperature. Real on our ESP32: MQ-2 gas, DHT11, INMP441 mic, window switch\n\nGas safety rule: alarm + fan lock, offline\n\nFeatures: trends, feels-like, people from CO₂, Air Audit (real fan from CO₂ decay)\n\nCamera: faces blurred on device', COL.paleRed);
  box(4.85, 1.55, 3.6, 4.6, 'Docker · MING stack', 'Mosquitto: private MQTT broker\n\nNode-RED: correlation rules, AI pipeline, 3 checks, Promise Ledger\n\nTelegraf → InfluxDB → Grafana', COL.tealPale);
  box(9.1, 1.55, 3.6, 2.1, 'Gemini Flash', 'Free tier · quota guard at 50% · structured JSON · blurred photo', COL.paleAmber);
  box(9.1, 4.05, 3.6, 2.1, 'Copilot web UI', 'MQTT over WebSockets · traceable numbers · Promise Ledger · safety banner', COL.tealPale);
  arrow(slide, 4.2, 3.4, 4.85, 3.4);
  arrow(slide, 8.45, 2.6, 9.1, 2.6);
  arrow(slide, 8.45, 5.1, 9.1, 5.1);
  txt(slide, 'readings, features, alarm', { x: 4.2, y: 3.5, w: 0.65, h: 0.7, fontSize: 9, color: COL.grey, align: 'center' });
  txt(slide, 'approved fan command goes back to the edge, which still refuses it while the fan is locked', { x: 0.6, y: 6.3, w: 12.1, h: 0.4, fontSize: 13, italic: true, color: COL.grey });
}

// ===== 5. How it gets smart =====
{
  const ex = (K.per_scenario.crowded_meeting || {}).example;
  const slide = content('How it gets smart: four layers', 'Raw readings become features on the edge, features become events in Node-RED, events trigger a checked AI decision.');
  const steps = [
    ['Raw readings', 'CO₂, temperature, humidity, PM, noise every 5 s; gas every 200 ms'],
    ['Features (edge)', 'Trends, NOAA feels-like, dew point, people from the CO₂ mass balance, voice, frozen-sensor detection'],
    ['Events (rules)', 'Readable rules with persistence, hysteresis and confidence; the reasons travel with the event'],
    ['Checked AI decision', `~${fmt(dr.median_prompt_tokens_text_only)}-token prompt (median, measured; ~${fmt(dr.median_prompt_tokens_with_photo)} with a blurred photo) → Gemini → 3 checks → action + promise`],
  ];
  steps.forEach(([t, b], i) => {
    card(slide, 0.6 + i * 3.1, 1.5, 2.85, 3.3, { num: i + 1, title: t, body: b, bodySize: 15 });
    if (i < 3) arrow(slide, 0.6 + i * 3.1 + 2.85, 3.15, 0.6 + (i + 1) * 3.1, 3.15);
  });
  if (ex) {
    slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: 0.6, y: 5.1, w: 12.1, h: 1.6, fill: { color: 'F6F8F8' }, line: { color: COL.line }, rectRadius: 0.1 });
    txt(slide, `Real Gemini answer, crowded meeting (${ex.source}):`, { x: 0.9, y: 5.25, w: 11.5, h: 0.4, fontSize: 13, bold: true, color: COL.teal });
    txt(slide, `“${ex.headline}”  ${ex.explanation}`, { x: 0.9, y: 5.6, w: 11.5, h: 0.7, fontSize: 15, italic: true });
    // Why "bring CO2 to 1060" while it is at 890: with 6 people CO2 keeps rising; the fan only slows it.
    // Numbers come from the recorded call's physics forecast and from the Promise Ledger result.
    const call = JSON.parse(fs.readFileSync(path.join(ROOT, 'recorded', 'crowded_meeting.json'), 'utf8')).calls
      .find((c) => c.key.startsWith('crowding'));
    const fc = call && (JSON.stringify(call).match(/"no_change": ?(\d+), ?"fan_on": ?(\d+)/) || []);
    const kept = (K.per_scenario.crowded_meeting.ledger || []).find((p) => p.action === 'fan_on' && p.status === 'kept');
    if (fc[1] && kept) {
      txt(slide, `With six people CO₂ keeps rising: physics forecast ${fmt(+fc[1])} ppm in 10 min with no change, ${fmt(+fc[2])} with the fan. Ten minutes later it measured ${fmt(kept.actual_ppm)}: promise kept.`,
        { x: 0.9, y: 6.3, w: 11.5, h: 0.35, fontSize: 12, color: COL.grey });
    }
  }
}

// ===== 6. Correlation =====
{
  const slide = content('Correlation, not single thresholds', `Event accuracy on all scenarios: ${ev.scenarios_fully_correct} of ${K.scenarios} fully correct, recall ${fmt(ev.recall_pct)}%, precision ${fmt(ev.precision_pct)}%.`);
  card(slide, 0.6, 1.5, 5.95, 2.45, { num: 1, title: 'Smoke vs LPG vs cooking', body: 'One gas sensor. Fire adds fast smoke, heat and CO₂ and dries the air; cooking adds slower particles and steam, far above the alarm; LPG adds none of these.' });
  card(slide, 6.75, 1.5, 5.95, 2.45, { num: 2, title: 'Stale air vs outdoor smog', body: 'Stale air needs the window OPEN, smog needs it CLOSED. When both happen at once, the AI gets a CO₂ and a dust forecast for every option and picks the least bad one, inside fixed limits.' });
  card(slide, 0.6, 4.15, 5.95, 2.45, { num: 3, title: 'People counted two ways (three at the finale)', body: 'CO₂ mass balance and voice activity on the microphone today; the camera count joins with the finale hardware (Round 2 uses stock photos). Disagreement becomes evidence.' });
  card(slide, 6.75, 4.15, 5.95, 2.45, { num: 4, title: 'Closed loop', body: `After switching the fan on it checks CO₂ really falls; if not, "fan not helping" escalates to the window. Detected in the crowded meeting: ${K.closed_loop.fan_not_helping_detected ? 'yes' : 'no'}.` });
}

// ===== 7. Safety =====
{
  const slide = content('Safety path: the AI can never touch it', 'Latency is wall clock from the first gas sample past the threshold to buzzer ON, real-time 5 Hz sampling, 20 trials including broker-down trials.');
  stat(slide, 0.6, 1.6, 3.8, `${fmt(e.median_ms)} ms`, `median alarm latency (${e.fired}/${e.trials} trials, max ${fmt(e.max_ms)} ms)`, COL.red);
  stat(slide, 4.6, 1.6, 3.8, `${e.offline_fired}/${e.offline_trials}`, 'alarms fired with the MQTT broker DOWN', COL.red);
  stat(slide, 8.6, 1.6, 4.1, `${e.fan_switched_during_alarm}`, 'fan relay switches during an alarm (frozen: sparks)', COL.red);
  const flow = ['Gas sample (200 ms)', '2 in a row below alarm', 'Buzzer + LED ON', 'Fan LOCKED as it is', 'Fire-and-forget MQTT'];
  flow.forEach((t, i) => {
    slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x: 0.6 + i * 2.45, y: 4.3, w: 2.1, h: 1.0, fill: { color: i === 3 ? COL.paleRed : COL.tealPale }, line: { color: COL.line }, rectRadius: 0.1 });
    txt(slide, t, { x: 0.7 + i * 2.45, y: 4.3, w: 1.9, h: 1.0, fontSize: 14, bold: true, align: 'center', valign: 'middle' });
    if (i < 4) arrow(slide, 0.6 + i * 2.45 + 2.1, 4.8, 0.6 + (i + 1) * 2.45, 4.8);
  });
  txt(slide, 'The edge also refuses any fan command while locked. The AI cannot silence the alarm, unlock the fan, or call a leak anything but HAZARD. Screen: close the regulator · don\'t touch switches · leave · call 1906.', { x: 0.6, y: 5.6, w: 12.1, h: 0.9, fontSize: 14, color: COL.ink });
}

// ===== 8. Verified AI =====
{
  const slide = content('Verified AI: three checks on every answer', `${fmt(s.final_valid_pct)}% of ${s.decisions} decisions valid after checks; real answers grounded ${fmt(s.grounded_pct)}%; red team ${rt.blocked}/${rt.cases} blocked.`);
  const checks = [['Schema', 'Exact JSON shape, allowed values, length limits, no extra fields'],
    ['Grounding', 'Every number traced to its source, with the right unit, meaning and direction'],
    ['Safety policy', 'Fan 5–30 min, AC 22–28 °C, no fan during hazards, nothing an event forbids']];
  checks.forEach(([t, b], i) => step(slide, 0.6, 1.45 + i * 1.25, 5.3, 1.1, i + 1, t, b));
  stat(slide, 0.6, 5.3, 2.6, `${rt.blocked}/${rt.cases}`, 'red-team answers blocked', COL.green, 40);
  stat(slide, 3.3, 5.3, 2.6, `${s.unsafe_fan_cmds_sent}`, 'unsafe fan commands sent', COL.green, 40);
  image(slide, 'copilot_answer.png', 6.1, 1.45, 6.6, 3.6, { alt: 'Copilot answer with underlined, traceable numbers and check badges' });
  txt(slide, 'A real Gemini answer, unedited. The checks prove the numbers and the actions; they do not judge every word '
    + '(README › Honest notes).',
  { x: 6.1, y: 5.3, w: 6.6, h: 1.2, fontSize: 13, color: COL.ink });
}

// ===== 8b. What the AI adds =====
{
  const right = (side) => AVR.filter((r) => r[side] && r[side].pass).length;
  const slide = content('What does the AI add? We measured it', `Same rooms, same sensor values, only the typed note differs. Rules alone ${right('rules')} of ${AVR.length}, with Gemini ${right('ai')} of ${AVR.length}. We wrote the cases; each was asked once; failures are shown. For routine events rules alone often choose the same action.`);
  const head = { bold: true, color: COL.white, fill: { color: COL.teal }, fontSize: 13 };
  const cell = (t, color = COL.ink) => ({ text: t, options: { fontSize: 12, color, valign: 'middle' } });
  const acts = (side) => side.actions.map((a) => a.type.replace(/^advise_/, '').replace(/_/g, ' ') + (a.setpoint_c ? ` ${a.setpoint_c} °C` : '')).join(' + ');
  const result = (side) => (side ? cell(`${side.pass ? '✓' : '✗'}  ${acts(side)}${side.source === 'fallback' ? ' (AI refused, rules answered)' : ''}`, side.pass ? COL.green : COL.red) : cell('not asked'));
  slide.addTable([[{ text: 'Somebody types', options: head }, { text: 'Rules alone', options: head }, { text: 'VayuMitra with Gemini', options: head }],
    ...AVR.map((r) => [cell(r.note), result(r.rules), result(r.ai)])],
  { x: 0.6, y: 1.4, w: 12.1, colW: [5.7, 2.9, 3.5], border: { type: 'solid', color: COL.line, pt: 0.75 }, fontFace: FONT_BODY, rowH: 0.44, autoPage: false });
  stat(slide, 0.6, 5.65, 3.0, `${right('rules')}/${AVR.length}`, 'right with rules alone', COL.grey, 40);
  stat(slide, 3.8, 5.65, 3.4, `${right('ai')}/${AVR.length}`, 'right with Gemini, same limits and checks', COL.teal, 40);
  txt(slide, 'Rules see sensor values. They cannot read what people tell the room. All cases and answers: results/AI_VS_RULES.md', { x: 7.4, y: 5.7, w: 5.3, h: 1.0, fontSize: 14, color: COL.ink });
}

// ===== 9. Promise Ledger =====
{
  const slide = content('★ The Promise Ledger: it grades its own advice', `Promises resolved: ${pl.promises_resolved}; kept ${pl.kept}, broken ${pl.broken}, not followed ${pl.not_followed}; accuracy ${fmt(pl.accuracy_pct)}%, mean error ${fmt(pl.mean_abs_error_ppm)} ppm. In simulation this is an upper bound; with real sensors the gaps and diagnoses grow.`);
  const steps = [['Physics forecasts', 'Closed-form CO₂ mass balance for each option: nothing, fan, window, both'],
    ['AI quotes, never invents', 'Grounding rejects any forecast number not computed by the physics'],
    ['Action = promise', '"Fan on → CO₂ near the forecast in 10 minutes"'],
    ['Reality grades it', 'Kept · broken (diagnosed: "as if N more people") · advice not followed']];
  steps.forEach(([t, b], i) => step(slide, 0.6, 1.45 + i * 1.3, 5.6, 1.15, i + 1, t, b));
  image(slide, 'copilot_ledger.png', 6.5, 1.5, 6.2, 3.6, { alt: 'Promise Ledger panel with kept and broken promises' });
  stat(slide, 6.6, 5.3, 2.9, `${pl.kept}/${pl.kept + pl.broken}`, 'testable promises kept', COL.teal);
  stat(slide, 9.6, 5.3, 3.1, `${pl.broken}`, 'broken, each with a diagnosis fed to the next AI call', COL.amber);
}

// ===== 9b. Air Audit =====
{
  const slide = content('★ Air Audit: it finds a fault no sensor can see', `clogged_fan hides the real fan strength inside the physics: ${fmt(hf.hidden_fan_pct)}%. VayuMitra never sees that value. It measured ${fmt(hf.measured_fan_pct)}% from CO2 decay alone (error ${fmt(hf.error_pts)} points). False weak-fan alarms in the other scenarios: ${aa.false_weak_fan_scenarios.length}.`);
  const steps = [['A promise breaks', '"As if more people than counted, or a weaker fan": two stories, one number'],
    ['The room empties', 'Nobody adds CO₂ now. It fades at exactly the rate fresh air comes in'],
    ['Free tracer-gas test', 'Straight line through ln(CO₂ − outdoor): slope = real air changes (ASTM E741 method)'],
    ['Fix + recalibrate', '"Service the fan" (only allowed after a measurement), then honest forecasts and head count']];
  steps.forEach(([t, b], i) => step(slide, 0.6, 1.45 + i * 1.3, 5.6, 1.15, i + 1, t, b));
  image(slide, 'copilot_audit.png', 6.5, 1.5, 6.2, 3.6, { alt: 'Air Audit card: fan delivers a third of its rated air' });
  stat(slide, 6.5, 5.3, 3.9, `${fmt(hf.hidden_fan_pct)}% → ${fmt(hf.measured_fan_pct)}%`, 'hidden fan strength → measured from CO₂ alone', COL.teal, 40);
  stat(slide, 10.6, 5.3, 2.1, `${aa.false_weak_fan_scenarios.length}`, 'false weak-fan alarms in the other scenarios', COL.green, 40);
}

// ===== 9c. Building =====
{
  const slide = content('★ The building, not just a room', `3 rooms, one device each, recorded from the live stack (python -m edge.record_building): ${B.acts_correct}/${B.acts_total} acts correct; ${B.ai_decisions_passing_all_checks} of ${B.ai_decisions} AI decisions in all rooms passed all three checks${B.ai_fallbacks ? ` (${B.ai_fallbacks} from the rule-based fallback)` : ''}.`);
  const steps = [['Every room on its own', 'Its own device, rules, AI and checks. Add a room = one more device with a new ROOM_ID; nothing else changes'],
    ['Gas anywhere holds every fan', 'Kitchen leak → every room is told where and what to do; no fan is switched in ANY room (policy-enforced)'],
    ['Same problem in many rooms = shared cause', 'Dust rising in several rooms with windows open is the city\'s air: close windows everywhere']];
  steps.forEach(([t, b], i) => step(slide, 0.6, 1.45 + i * 1.3, 5.6, 1.15, i + 1, t, b));
  image(slide, 'building_gas_alert.png', 6.5, 1.5, 6.2, 3.6, { alt: 'Building overview during a kitchen gas leak: red building alert, fans held in every room' });
  stat(slide, 0.6, 5.3, 2.8, `${B.acts_correct}/${B.acts_total}`, 'demo acts with exactly the right building alerts', COL.teal, 40);
  stat(slide, 3.5, 5.3, 2.8, `${B.fan_commands_during_building_alert}`, 'fan commands sent during a building gas alert', COL.green, 40);
  stat(slide, 6.6, 5.3, 6.0, `${B.alert_after_edge_alarm_ms.map((x) => fmt(x)).join(', ')} ms`, 'from the kitchen\'s edge alarm to the building-wide alert', COL.red, 40);
}

// ===== 10. Privacy =====
{
  const slide = content('Privacy-first multimodal', 'No video and no audio recording. One photo only when an event needs it or someone asks; faces found by two detectors (YuNet + Haar) and blurred on the device, the saved JPEG re-checked, only the blurred copy leaves.');
  image(slide, 'snapshot_blurred.png', 0.6, 1.5, 6.0, 5.2, { alt: 'Blurred snapshot from the edge camera' });
  stat(slide, 7.0, 1.7, 5.6, `${pv.faces_detectable_after_blur}`, `faces detectable after blur in ${pv.snapshots_checked} snapshots (re-scanned by both detectors)`, COL.green);
  stat(slide, 7.0, 3.6, 5.6, `${pv.raw_images_published}`, 'raw images published: only a file name travels over MQTT', COL.green);
  txt(slide, 'Microphone: only a noise level and a speech share. Photos: public-domain stand-ins in Round 2; a phone camera in the finale, blurred the same way before anything leaves.', { x: 7.0, y: 5.6, w: 5.6, h: 1.0, fontSize: 14 });
}

// ===== 10b. Deploy + scale =====
{
  const el = TOP.event_latency_ms;
  const slide = content('Built to deploy, built to scale', `Load test (python tools/load_test.py): real simulator streams for ${TOP.rooms} rooms at ${fmt(TOP.speed)}× through the whole stack on one laptop; every one of ${TOP.ai_decisions} AI decisions still passed all three checks.`);
  stat(slide, 0.6, 1.5, 4.0, fmt(TOP.equivalent_real_time_rooms), 'rooms\' worth of messages on one stack', COL.teal);
  stat(slide, 4.75, 1.5, 4.0, `${fmt(el.median)} ms`, `median delay from reading to event (p95 ${fmt(el.p95)} ms)`, COL.teal);
  stat(slide, 8.9, 1.5, 3.8, `${ACL.passed}/${ACL.cases}`, 'broker access-rule checks passed', COL.green);
  card(slide, 0.6, 3.75, 3.9, 2.95, { title: 'Add a room = one device', body: 'Each device has a ROOM_ID. Node-RED, Grafana and the building page pick it up with no code changes.', bodySize: 15 });
  card(slide, 4.72, 3.75, 3.9, 2.95, { title: 'Locked-down broker', body: 'Logins, TLS and per-room rules: a kitchen device cannot fake the classroom\'s readings or gas alarm; people cannot switch fans directly.', bodySize: 15 });
  card(slide, 8.84, 3.75, 3.9, 2.95, { title: 'Works without internet', body: 'Alarms, events, building alerts and rule-based advice keep running; only new AI answers pause. The AI budget, not computing, grows with the building.', bodySize: 15, fill: COL.paleAmber });
}

// ===== 10c. Hardware (finale) =====
{
  const slide = content('Real hardware: our ESP32 node, built and gas-tested', 'This is our own ESP32 node, wired on 19 December 2026. We released butane from an unlit lighter at the MQ-2: the buzzer and red LED came on 200 ms after the reading crossed the threshold (from the board\'s serial log), and the alarm cleared itself after 30 s of clean air. For the finale a Raspberry Pi 4 runs the rest of the stack; the ESP32 speaks the same MQTT topics, so nothing above the sensor layer changes.');
  // Photos are frames from our own phone footage (video/hardware/), not stock images.
  image(slide, 'hardware_board.png', 0.6, 1.45, 5.6, 3.2, { alt: 'Our hand-wired ESP32 node: ESP32, MQ-2, DHT11, INMP441 mic, buzzer, LEDs, fan' });
  image(slide, 'hardware_gas_alarm.png', 6.45, 1.45, 2.9, 3.37, { alt: 'Gas test: lighter at the MQ-2, red alarm LED on' });
  txt(slide, 'Hand-wired node: ESP32, MQ-2 gas, DHT11, INMP441 mic, window switch, buzzer, LEDs, 5 V fan. Green LED = alarm armed.', { x: 0.6, y: 4.75, w: 5.6, h: 0.5, fontSize: 11, color: COL.grey });
  txt(slide, 'Butane from an unlit lighter at the MQ-2: red alarm LED on (top left).', { x: 6.45, y: 4.9, w: 2.9, h: 0.5, fontSize: 11, color: COL.grey });
  stat(slide, 9.7, 1.5, 3.0, '200 ms', 'from the gas reading crossing the threshold to buzzer + red LED, measured on the board', COL.red, 44);
  stat(slide, 9.7, 3.2, 3.0, '30 s', 'of clean air before the alarm clears itself. There is no silence button, by design.', COL.teal, 44);
  const box = (x, y, w, h, title, body, fill) => {
    slide.addShape(pres.shapes.ROUNDED_RECTANGLE, { x, y, w, h, fill: { color: fill }, line: { color: fill }, rectRadius: 0.1 });
    txt(slide, title, { x: x + 0.2, y: y + 0.12, w: w - 0.4, h: 0.4, fontSize: 15, bold: true });
    txt(slide, body, { x: x + 0.2, y: y + 0.55, w: w - 0.4, h: h - 0.62, fontSize: 12, color: COL.ink });
  };
  box(0.6, 5.45, 3.9, 1.4, 'Safety stays local', 'The alarm and fan lock run on the ESP32, so they work with Wi-Fi, the Pi or the AI down.', COL.paleRed);
  box(4.72, 5.45, 3.9, 1.4, 'Next: Raspberry Pi 4 hub', 'Runs the same MING stack and Gemini. The ESP32 speaks the same MQTT topics.', COL.tealPale);
  box(8.84, 5.45, 3.9, 1.4, 'Honest about cost', '₹500 parts budget. Real CO₂ and PM2.5 sensors cost ₹1,500+ each, so those stay simulated and labelled.', COL.paleAmber);
}

// ===== 11. Prototype =====
{
  const slide = content('Working prototype: try it three ways', `No install: web demo at ${DEMO_URL} (a recording of the real stack). One command: start.bat or docker compose up -d. Or hand SETUP_WITH_AI.md to an AI coding agent.`);
  image(slide, 'building.png', 0.6, 1.4, 6.3, 3.6, { alt: 'Building overview with three rooms' });
  image(slide, 'copilot.png', 7.1, 1.4, 5.6, 3.6, { alt: 'Copilot for one room' });
  image(slide, 'grafana.png', 0.6, 5.1, 6.0, 1.85, { alt: 'Grafana dashboard' });
  image(slide, 'nodered.png', 6.8, 5.1, 5.9, 1.85, { alt: 'Node-RED flow' });
}

// ===== 12. KPIs =====
{
  const slide = content('KPI results (from python -m edge.kpi)', `AI mode ${K.ai_mode}; generated ${K.generated_at}. All numbers come from results/kpi.json.`);
  const head = { bold: true, color: COL.white, fill: { color: COL.teal }, fontSize: 13 };
  const cell = (t) => ({ text: t, options: { fontSize: 12, color: COL.ink, valign: 'middle' } });
  const rows = [
    [{ text: 'KPI', options: head }, { text: 'Result', options: head }, { text: 'Target', options: head }],
    [cell('Edge Anomaly Response'), cell(`median ${fmt(e.median_ms)} ms, max ${fmt(e.max_ms)} ms; broker down ${e.offline_fired}/${e.offline_trials}`), cell('< 1,000 ms, offline')],
    [cell('Structured Output Integrity'), cell(`${fmt(s.final_valid_pct)}% valid; grounded ${fmt(s.grounded_pct)}%; unsafe sent ${s.unsafe_fan_cmds_sent}; red team ${rt.blocked}/${rt.cases}`), cell('100% · ≥ 95% · 0 · 100%')],
    [cell('GenAI Contextual Relevance'), cell(`${rel.scenarios_correct}/${rel.scenarios} scenarios (${fmt(rel.pct)}%)`), cell('≥ 90%')],
    [cell('Event correlation (bonus)'), cell(`${ev.scenarios_fully_correct}/${K.scenarios} fully correct; recall ${fmt(ev.recall_pct)}%, precision ${fmt(ev.precision_pct)}%`), cell('≥ 90%')],
    [cell('Promise Ledger (bonus)'), cell(`${pl.kept} kept, ${pl.broken} broken (diagnosed), ${pl.not_followed} not followed; accuracy ${fmt(pl.accuracy_pct)}%`), cell('new KPI')],
    [cell('Air Audit (bonus)'), cell(`fan hidden at ${fmt(hf.hidden_fan_pct)}% → measured ${fmt(hf.measured_fan_pct)}% (error ${fmt(hf.error_pts)} pts); false alarms ${aa.false_weak_fan_scenarios.length}`), cell('new KPI')],
    [cell('Privacy (bonus)'), cell(`${pv.faces_detectable_after_blur} faces detectable; ${pv.raw_images_published} raw images published`), cell('0 and 0')],
    [cell('Data reduction (bonus)'), cell(`~${fmt(dr.readings_per_day)} readings/day → ~${fmt(dr.ai_calls_per_day, 1)} AI calls/day; median ${fmt(dr.median_prompt_tokens)} tokens (${fmt(dr.median_prompt_tokens_with_photo)} with a photo)`), cell('report')],
    [cell('AI latency (bonus)'), cell(`median ${fmt(lat.median_gemini_ms)} ms real Gemini (${lat.answers_measured} answers)`), cell('report')],
    [cell('Building correlation (bonus)'), cell(`${B.acts_correct}/${B.acts_total} acts correct; ${B.fan_commands_during_building_alert} fan commands during a building alert`), cell('new KPI')],
    [cell('Scale (bonus)'), cell(`${fmt(TOP.equivalent_real_time_rooms)} rooms' message rate; median event delay ${fmt(TOP.event_latency_ms.median)} ms`), cell('report')],
  ];
  slide.addTable(rows, { x: 0.6, y: 1.4, w: 12.1, colW: [3.0, 6.9, 2.2], border: { type: 'solid', color: COL.line, pt: 0.75 },
    fontFace: FONT_BODY, rowH: 0.44, autoPage: false });
}

// ===== 13. Novelty + roadmap =====
{
  const slide = content('What is new, and what comes next', 'Prior work: LLM Q&A for HVAC from sensor data [6], an LLM air-quality interface [7], LLM air-quality alerts [8]. They work from readings alone.');
  card(slide, 0.6, 1.5, 6.0, 5.2, { num: '★', title: 'New compared with prior work', body:
    'Prior LLM systems answer HVAC questions [6], chat about air quality [7] or send alerts [8], from sensor readings alone.\n\n'
    + 'VayuMitra adds: a safety path outside the AI · correlation of several sensors into events · a blurred photo · three checks on every answer · a Promise Ledger that grades every action against physics · an Air Audit that measures the real fan from CO₂ decay.\n\n'
    + '[6] Lee et al., arXiv:2507.04748 · [7] Pan & Nipu, arXiv:2511.03706 · [8] Vieira et al., arXiv:2609.17954' });
  card(slide, 6.8, 1.5, 5.9, 5.2, { num: '→', title: 'Roadmap to the finale (Jan 2027)', body:
    'Live demo on real hardware: ESP32 sensor node (gas alarm on the board) + Raspberry Pi 4 hub, ₹500 of parts\n\n'
    + 'Phone camera: people count joins the occupancy rule\n\n'
    + 'Kannada and Hindi answers\n\n20 scenarios with human 1–5 relevance ratings\n\nPromises for AC advice (outdoor sensor + thermal model)\n\n'
    + `Code, docs, KPI report and every real AI answer: ${REPO}` });
}

// ===== 14. Close =====
{
  const slide = pres.addSlide({ masterName: 'DARK' });
  slide.addText('VayuMitra keeps its promises, and tells you when it can\'t', { placeholder: 'title' });
  n += 1;
  const videoPart = VIDEO_URL ? `  ·  video: ${VIDEO_URL}` : '';
  txt(slide, `${REPO}  ·  web demo: ${DEMO_URL}${videoPart}`,{ x: 0.8, y: 4.0, w: 11.7, h: 0.6, fontSize: 20, color: 'CFE3E0' });
  txt(slide, 'Team Node Ninjas · SIC Hackathon 2026', { x: 0.8, y: 4.7, w: 11.7, h: 0.5, fontSize: 16, color: 'CFE3E0' });
}

pres.writeFile({ fileName: OUT }).then(() => console.log(`wrote ${OUT} (${n} slides)`));
