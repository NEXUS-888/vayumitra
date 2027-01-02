// VayuMitra Copilot UI, one room: room.html?room=room2. Subscribes to the private MQTT broker
// over WebSockets and renders live readings, the checked AI answer (with traceable numbers), the
// Promise Ledger and events. Tabs show every room's status; alerts from other rooms appear on top.
// Plain JavaScript, no build step. The page starts calm; "Show details" adds the rest.
const ROOM_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;          // same rule as node-red/lib/topics.js
const asked = new URLSearchParams(location.search).get('room') || '';
const ROOM_ID = ROOM_RE.test(asked) && asked !== 'building' ? asked : 'room1';
const ROOM = `vayumitra/${ROOM_ID}`;
if (new URLSearchParams(location.search).has('embed')) document.body.classList.add('embed');   // shown inside the Test Lab page
const HOST = location.hostname || 'localhost';
const BROKER = location.protocol === 'https:' ? `wss://${HOST}:8884` : `ws://${HOST}:9001`;   // 8884 = mosquitto/production
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (x, d = 0) => (typeof x === 'number' && Number.isFinite(x)
  ? x.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : '–');
const clock = (ts) => (ts ? new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');

// Questions with recorded real answers (same list as edge/kpi.py)
const QUESTIONS = {
  normal_day: ['How is the air in this room?'],
  crowded_meeting: ['Why is the room stuffy?', 'Did opening the window help?'],
  heat_humidity_afternoon: ['Should I switch on the fan?'],
  monsoon_muggy: ['Why does the room feel sticky?'],
  lpg_leak: ['What should I do right now?'],
  cooking: ['Is it safe to keep cooking?'],
  smog_meeting: ['Should we open the window?'],
  exam_quiet: ['Why is the fan off?'],
  outdoor_pollution: ['Should I open the window for fresh air?'],
  sensor_fault: ['Can I trust the CO2 reading?'],
  clogged_fan: ["Why didn't the fan clear the air?"],
  esp32_live: ['Why is the room stuffy?', 'Should I open the window?'],   // real room: answered live, not recorded
};
const STATUS_WORD = { CAREFUL: 'Take care', CLEAR: 'All clear', GOOD: 'Good', STUFFY: 'Stuffy', UNCOMFORTABLE: 'Uncomfortable', HAZARD: 'Hazard', SENSOR_FAULT: 'Sensor fault' };
const ACTION_TEXT = {
  fan_on: (a) => `Exhaust fan ON for ${a.duration_min} min`,
  fan_off: () => 'Exhaust fan OFF',
  advise_open_window: () => 'Open the window',
  advise_close_window: () => (state.tel.window_open === false ? 'Keep the window shut' : 'Close the window'),
  advise_break: () => 'Take a short break outside the room',
  advise_ac: (a) => `Use the AC: ${a.mode === 'dry' ? 'dry mode' : 'cool'} at ${a.setpoint_c} °C`,
  advise_leave_room: () => 'Leave the room now',
  advise_check_sensor: () => 'Check the sensor',
  advise_service_fan: () => 'Service the fan (clean the filter)',
  no_action: () => 'No action needed',
};

const state = { simNowS: 0, scenario: null, tel: {}, feat: {}, gas: null, gasSimulated: false, alarm: false, gasElsewhere: null, fan: null, promises: new Map(), events: [] };

// ---------------- tiles ----------------
const arrow = (slope, flat) => (slope > flat ? '↑' : slope < -flat ? '↓' : '→');
// Each tile leads with ONE plain word (what a normal user needs), then the number for those who want it.
// word(v) returns [_, word, level]; level: '' fine · 'warn' worth attention · 'bad' act now
const band = (v, steps) => steps.find(([max]) => v < max) || steps[steps.length - 1];
const TILES = [
  { id: 'co2', field: 'co2_ppm', label: 'Fresh air', unit: 'ppm CO₂', v: () => state.tel.co2_ppm, d: 0,
    word: (v) => band(v, [[800, 'Fresh', ''], [1000, 'OK', ''], [1500, 'Stuffy', 'warn'], [Infinity, 'Very stuffy', 'bad']]),
    sub: () => (state.feat.occ_co2 !== undefined ? `about ${state.feat.occ_co2} ${state.feat.occ_co2 === 1 ? 'person' : 'people'} breathing here` : ''),
    trend: () => state.feat.co2_slope, flat: 2 },
  { id: 'temp', field: 'temp_c', label: 'Temperature', unit: '°C', v: () => state.tel.temp_c, d: 1,
    // judged by "feels like" (heat index), which is what the body notices
    word: () => band(state.feat.heat_index_c ?? 0, [[20, 'Cool', ''], [27, 'Comfortable', ''], [30, 'Warm', ''], [32, 'Hot', 'warn'], [Infinity, 'Very hot', 'bad']]),
    sub: () => (state.feat.heat_index_c !== undefined ? `feels like ${num(state.feat.heat_index_c, 1)} °C` : ''),
    trend: () => state.feat.temp_slope, flat: 0.3 },
  { id: 'rh', field: 'rh_pct', label: 'Humidity', unit: '%', v: () => state.tel.rh_pct, d: 0,
    word: (v) => (state.feat.dew_point_c >= 20 ? [0, 'Muggy', 'warn'] : v < 30 ? [0, 'Dry', ''] : [0, 'Comfortable', '']),
    sub: () => (state.feat.dew_point_c >= 20 ? 'damp air: a fan will not help' : 'not damp'),
    trend: () => state.feat.rh_slope, flat: 0.5 },
  { id: 'pm', field: 'pm25', label: 'Dust & smoke', unit: 'µg/m³ PM2.5', v: () => state.tel.pm25, d: 0,
    // India's CPCB air quality bands for PM2.5 (24-h): 30 / 60 / 90 / 120 / 250
    word: (v) => band(v, [[31, 'Good', ''], [61, 'Satisfactory', ''], [91, 'Moderate', 'warn'], [121, 'Poor', 'warn'], [251, 'Very poor', 'bad'], [Infinity, 'Severe', 'bad']]),
    sub: () => (typeof state.tel.outdoor_pm25 === 'number' ? `${num(state.tel.outdoor_pm25)} outside, India limit 60` : 'India limit 60'), trend: () => state.feat.pm25_slope, flat: 1 },
  { id: 'noise', field: 'noise_db', label: 'Noise', unit: 'dBA', v: () => state.tel.noise_db, d: 0,
    word: () => band(state.feat.noise_avg5 ?? state.tel.noise_db ?? 0, [[45, 'Quiet', ''], [55, 'Normal', ''], [65, 'Noisy', 'warn'], [Infinity, 'Very noisy', 'bad']]),
    sub: () => ({ present: 'people talking', likely_present: 'some voices', empty: 'no voices' })[state.feat.occ_voice] || '',
    trend: () => 0, flat: 1 },
  { id: 'gas', simulated: () => state.gasSimulated, label: 'Gas (LPG / smoke)', unit: 'Rs/R0', v: () => state.gas, d: 2,
    word: (v) => (state.alarm || v < 0.8 ? [0, 'LEAK', 'bad'] : v < 8.5 ? [0, 'Vapours', 'warn'] : [0, 'Safe', '']),
    sub: () => 'alarm below 0.80 (lower = more gas)', trend: () => -(state.feat.gas_slope || 0), flat: 0.1 },
];
function renderWindow() {
  const open = state.tel.window_open;
  $('window').hidden = typeof open !== 'boolean';      // the web demo's recording does not have it
  if ($('window').hidden) return;
  const sim = (state.tel.simulated || []).includes('window_open') ? ' (simulated)' : '';      // ESP32 room only
  $('window').className = `fan ${open ? 'on' : ''}`;
  $('window-text').textContent = `Window ${open ? 'open' : 'shut'}${sim}`;
}
function renderTiles() {
  $('tiles').innerHTML = TILES.map((t) => {
    const v = t.v();
    const has = typeof v === 'number';
    const [, word, level] = has ? t.word(v) : [null, '–', ''];
    const tr = t.trend();
    // ESP32 room only. The gas value comes straight from the board, which says itself if it is simulated
    const sim = (t.simulated ? t.simulated() : (state.tel.simulated || []).includes(t.field)) ? ' <small>simulated</small>' : '';
    return `<div class="tile ${level}"><div class="label"><span>${t.label}${sim}</span>`
      + `<span class="trend" title="trend">${has && typeof tr === 'number' ? arrow(tr, t.flat) : ''}</span></div>`
      + `<div class="word">${word}</div>`
      + `<div class="value">${num(v, t.d)}<span class="unit">${t.unit}</span></div><div class="sub">${esc(t.sub())}</div></div>`;
  }).join('');
}

// ---------------- AI answer ----------------
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function explanationHtml(text, grounding) {
  let html = '';
  let pos = 0;
  for (const g of grounding.filter((x) => x.where === 'explanation' || x.where === 'headline')) {
    const re = new RegExp(`(?<![A-Za-z\\d.,])${escRe(g.text)}(?![\\d])`, 'g');
    re.lastIndex = pos;
    const m = re.exec(text);
    if (!m) continue;
    html += esc(text.slice(pos, m.index))
      + `<span class="num" tabindex="0" data-src="${esc(g.source)}">${esc(g.text)}</span>`;
    pos = m.index + g.text.length;
  }
  return html + esc(text.slice(pos));
}

function renderDecision(m) {
  const d = m.decision;
  $('status').dataset.status = d.room_status;
  $('status-word').textContent = STATUS_WORD[d.room_status] || d.room_status;
  $('headline').textContent = d.headline;
  const g = (m.grounding || []).filter((x) => x.where === 'explanation');
  $('explanation').innerHTML = explanationHtml(d.explanation, g);
  const c = m.checks || {};
  const badge = (ok, label, tip) => `<span class="badge ${ok ? '' : 'fail'}" title="${tip}">${ok ? '✓' : '✗'} ${label}</span>`;
  // Plain names for the three checks (the technical name is in the tooltip)
  $('badges').innerHTML = badge(c.schema, 'Format OK', 'Schema check: the answer has the required shape')
    + badge(c.grounding, 'Numbers checked', 'Grounding check: every number comes from a real reading or forecast')
    + badge(c.policy, 'Safe actions', 'Policy check: actions passed the safety rules')
    + `<span class="badge neutral">${m.source === 'fallback' ? 'rule-based answer' : m.source === 'replay' ? 'real Gemini · replayed' : 'live Gemini'}</span>`;
  const auto = d.actions.filter((a) => a.type === 'fan_on' || a.type === 'fan_off');
  const advice = d.actions.filter((a) => !(a.type === 'fan_on' || a.type === 'fan_off'));
  const li = (a) => `<li><b>${esc((ACTION_TEXT[a.type] || (() => a.type))(a))}</b><span>${esc(a.reason)}</span></li>`;
  $('auto-actions').innerHTML = auto.length ? auto.map(li).join('') : '<li class="muted">Nothing switched</li>';
  $('advice-actions').innerHTML = advice.length ? advice.map(li).join('') : '<li class="muted">No advice</li>';
  const why = m.trigger.kind === 'question' ? `Question: “${esc(m.trigger.question)}”`
    : m.trigger.kind === 'note' ? 'Trigger: your note about the room'
    : `Trigger: ${m.trigger.changes.map((x) => `${x.type.replace(/_/g, ' ')} ${x.state}`).join(', ')}`;
  const lat = m.gemini_latency_ms ? ` · Gemini ${num(m.gemini_latency_ms / 1000, 1)} s` : '';
  const by = m.source !== 'fallback' ? esc(m.model)
    : m.model ? `answered by the rules (the answer from ${esc(m.model)} did not fit)` : 'answered by the rules, no AI used';
  $('source').innerHTML = `${why} · ${by}${lat} · ${clock(m.ts)}`;
  if (m.trigger.kind === 'question') { $('ask-form').querySelector('button').disabled = false; }
  if ('note' in m) showNote(m.note, m.note_avoid);
  careful();
}

// A gas alarm in another room: this room's own air may be fine, but it must not look like "all clear"
// and its older advice ("no action needed", "use the AC") must not stand next to "do not switch anything".
const LOOKS_FINE = ['GOOD', 'CLEAR', 'WAITING'];
function careful() {
  if (!state.gasElsewhere) return;
  $('explanation').textContent = 'The gas alarm in the building comes first. New advice for this room follows when it is over.';
  $('badges').innerHTML = '<span class="badge neutral">fixed rule, no AI</span>';
  $('auto-actions').innerHTML = '<li class="muted">Nothing switched</li>';
  $('advice-actions').innerHTML = `<li><b>Do not switch anything on or off</b><span>Leave calmly, away from: ${esc(state.gasElsewhere)}</span></li>`;
  if (!LOOKS_FINE.includes($('status').dataset.status)) return;
  $('status').dataset.status = 'CAREFUL';
  $('status-word').textContent = STATUS_WORD.CAREFUL;
  $('headline').textContent = `This room's air is fine, but there is a gas alarm: ${state.gasElsewhere}`;
}
function renderFan() {
  const m = state.fan;
  if (!m) return;
  $('fan').className = `fan ${m.fan_locked ? 'locked' : m.fan_on ? 'on' : ''}`;
  $('fan-text').textContent = m.fan_locked ? `Fan LOCKED (${m.fan_on ? 'on' : 'off'})`
    : `${m.fan_on ? 'Fan ON' : 'Fan off'}${state.gasElsewhere ? ', held (gas alarm)' : ''}`;
}

// Hover/tap a number: where did it come from?
function showTip(el) {
  const tip = $('tooltip');
  tip.textContent = `From: ${el.dataset.src}`;
  tip.hidden = false;
  const r = el.getBoundingClientRect();
  tip.style.left = `${Math.min(r.left, window.innerWidth - 340)}px`;
  tip.style.top = `${r.bottom + 8}px`;
}
document.addEventListener('mouseover', (e) => { if (e.target.classList.contains('num')) showTip(e.target); });
document.addEventListener('focusin', (e) => { if (e.target.classList.contains('num')) showTip(e.target); });
document.addEventListener('mouseout', (e) => { if (e.target.classList.contains('num')) $('tooltip').hidden = true; });
document.addEventListener('focusout', () => { $('tooltip').hidden = true; });

// ---------------- Promise Ledger ----------------
const PROMISE_TEXT = { fan_on: 'Fan on', advise_open_window: 'Open window' };
function renderLedger(summary) {
  if (summary) {
    const tested = summary.kept + summary.broken;
    $('ledger-score').innerHTML = tested
      ? `Promises kept: <b>${summary.kept} of ${tested}</b> (${summary.accuracy_pct}%)${summary.not_followed ? ` · ${summary.not_followed} not followed in time` : ''}`
      : summary.not_followed ? `No promise tested yet · ${summary.not_followed} not followed in time`
      : `${summary.made} promise${summary.made === 1 ? '' : 's'} made, waiting for the check`;
  }
  const items = [...state.promises.values()].reverse();
  $('ledger').innerHTML = items.map((p) => {
    const open = p.status === 'open';
    const progress = open ? Math.max(0, Math.min(1, (state.simNowS - p.made_s) / (p.due_s - p.made_s))) : 1;
    const verdict = open ? `due in ${Math.max(0, Math.ceil((p.due_s - state.simNowS) / 60))} min`
      : { kept: 'KEPT', broken: 'BROKEN', not_followed: p.window_open_s > 0 ? 'FOLLOWED LATE' : 'NOT FOLLOWED' }[p.status];
    const nums = open ? `${num(p.from_ppm)} → forecast ${num(p.predicted_ppm)} ppm`
      : `forecast ${num(p.predicted_ppm)} · actual ${num(p.actual_ppm)} ppm`;
    return `<li class="promise ${p.status}"><div class="row"><span class="what">${PROMISE_TEXT[p.action] || p.action}</span>`
      + `<span class="verdict">${verdict}</span></div><div class="nums">${nums}</div>`
      + (open ? `<div class="bar"><i style="width:${Math.round(progress * 100)}%"></i></div>` : `<div class="diag">${esc(p.diagnosis || '')}</div>`)
      + '</li>';
  }).join('') || '';
}

// ---------------- events ----------------
function renderTimeline() {
  $('timeline').innerHTML = state.events.slice(-30).reverse().map((e) => `<li class="${e.state} ${e.severity}">`
    + `<span class="t">${clock(e.ts)}</span> <span class="ev">${esc(e.label)}</span> · ${esc({ started: 'started', updated: 'changed', ended: 'over' }[e.state] || e.state)}`
    + (e.state !== 'ended' ? ` · ${esc(e.confidence)} confidence<br><span class="muted">${esc(e.summary)}</span>` : ` <span class="muted">(${esc(e.reason || '')})</span>`)
    + '</li>').join('') || '<li class="muted">No events yet</li>';
}

// ---------------- Air Audit (edge/air_audit.py) ----------------
function renderAudit() {
  const f = state.feat;
  const card = $('audit');
  if (typeof f.audit_ach_measured === 'number') {
    const pct = f.audit_fan_pct;
    card.dataset.state = typeof pct !== 'number' ? 'info' : pct < 60 ? 'weak' : 'ok';
    $('audit-result').innerHTML = typeof pct === 'number'
      ? `Fan delivers <b>${num(pct)}%</b> of its rated air${pct < 60 ? ': needs service' : ''}`
      : `Fresh air measured: <b>${num(f.audit_ach_measured, 2)}</b> air changes/h`;
    $('audit-detail').textContent = `Measured ${num(f.audit_ach_measured, 2)} air changes/h from CO₂ decay; `
      + `assumed ${num(f.audit_ach_assumed, 1)}. Precision ±${num(f.audit_precision_pct, 1)}%. `
      + 'Forecasts and the head count now use the measured value.';
  } else if (f.audit_running) {
    card.dataset.state = 'running';
    $('audit-result').textContent = 'Measuring now: room empty, CO₂ fading…';
    $('audit-detail').textContent = f.fan_on ? 'The fan stays on until the 5-minute test finishes.' : '';
  } else {
    card.dataset.state = 'idle';
    $('audit-result').textContent = 'Waiting for an empty room';
    $('audit-detail').textContent = '';
  }
}

// Before the first AI answer of a story: if the rules see no active problem, say "All clear"
// (the AI is only asked when something changes, so a calm room may never need it).
function calmCheck() {
  const band = $('status');
  if (!['WAITING', 'CLEAR'].includes(band.dataset.status) || state.alarm) return;
  const last = new Map();
  for (const e of state.events) last.set(e.type, e.state);
  const active = [...last.values()].filter((s) => s !== 'ended').length;
  band.dataset.status = active ? 'WAITING' : 'CLEAR';
  $('status-word').textContent = active ? 'Checking' : 'All clear';
  $('headline').textContent = active ? 'Something changed: the AI answer is on its way'
    : 'The rules see no problem right now';
  careful();
}

// Gas alarm: the status band turns to Hazard at once, before any AI answer
function showHazard() {
  $('status').dataset.status = 'HAZARD';
  $('status-word').textContent = 'Hazard';
  $('headline').textContent = 'Gas detected: leave the room now';
}

const sensorKind = (source, scenario, lab) => (source === 'esp32' ? (lab ? 'real ESP32 board, simulated readings are marked' : 'real ESP32 sensors')
  : scenario === 'custom' ? 'simulated, set by hand in the Test Lab' : 'simulated sensors');

function resetForScenario(name, label) {
  state.scenario = name;
  state.promises.clear();
  state.events = [];
  renderLedger({ made: 0, kept: 0, broken: 0, not_followed: 0 });
  $('ledger-score').textContent = 'No promises yet';
  renderTimeline();
  $('status').dataset.status = 'WAITING';
  $('status-word').textContent = 'Listening';
  $('headline').textContent = label;
  clearAnswer();
  showNote(null);
  const chips = QUESTIONS[name] || [];
  $('ask-chips').innerHTML = chips.map((q) => `<button type="button">${esc(q)}</button>`).join('');
  careful();
}
function clearAnswer() {
  $('explanation').textContent = 'No AI answer yet. The AI is called only when something changes.';
  $('badges').innerHTML = '';
  $('auto-actions').innerHTML = '<li class="muted">Nothing yet</li>';
  $('advice-actions').innerHTML = '<li class="muted">Nothing yet</li>';
  $('source').textContent = '';
}

// ---------------- MQTT ----------------
const client = mqtt.connect(BROKER, { clientId: `copilot-${Math.random().toString(16).slice(2, 8)}`, reconnectPeriod: 2000 });
client.on('connect', () => {
  $('conn').textContent = 'live';
  $('conn').className = 'chip ok';
  // everything about this room, plus just enough about the others for the tabs and alerts
  client.subscribe([`${ROOM}/#`, 'vayumitra/+/scenario', 'vayumitra/+/ai/decision', 'vayumitra/+/safety',
    'vayumitra/building/active', AI_SWITCH.state, 'vayumitra/+/lab/info']);
});
client.on('close', () => { $('conn').textContent = 'offline'; $('conn').className = 'chip bad'; });

const handlers = {
  scenario: (m) => {
    if (m.name !== state.scenario) {
      state.run = null;                 // a new story: its first features message is not a restart
      resetForScenario(m.name, m.source === 'esp32' && state.tel.source !== 'esp32' ? 'Waiting for the ESP32 board to connect' : m.label);
      // A retained AI answer may have arrived first: show it if it belongs to this scenario
      if (state.lastDecision && state.lastDecision.scenario === m.name) renderDecision(state.lastDecision);
      if (state.alarm) showHazard();
    }
    $('sensor-kind').textContent = sensorKind(m.source, m.name, m.lab);
    $('scenario').textContent = m.source === 'esp32' ? `${roomName()} · ${m.label}${m.lab ? ' (simulated)' : ''}`
      : `${roomName()} · scenario: ${m.name.replace(/_/g, ' ')} · ${m.label} (simulated)`;
  },
  telemetry: (m) => {
    state.tel = m;
    $('sensor-kind').textContent = sensorKind(m.source, m.scenario, m.lab);
    renderTiles();
    renderWindow();
  },
  features: (m) => {
    if (m.run_id && state.run && m.run_id !== state.run && m.scenario === state.scenario) {
      resetForScenario(m.scenario, 'Starting again');          // same scenario played again
    }
    state.run = m.run_id || state.run;
    if (m.scenario && m.scenario !== state.scenario) {          // page opened mid-scenario
      resetForScenario(m.scenario, 'Listening to the room');
      if (state.tel.source !== 'esp32') $('scenario').textContent = `${roomName()} · scenario: ${m.scenario.replace(/_/g, ' ')} (simulated)`;
    }
    state.feat = m; state.simNowS = Date.parse(m.ts) / 1000; renderTiles(); renderLedger(); renderAudit(); calmCheck();
  },
  gas: (m) => {
    state.gas = m.gas_rs_r0; state.gasSimulated = Boolean(m.simulated); state.alarm = m.alarm; renderTiles();
    if (m.alarm && $('status').dataset.status !== 'HAZARD') showHazard();
  },
  safety: (m) => {
    state.alarm = Boolean(m.alarm);
    if (state.alarm) showHazard();     // the alarm never waits for the AI
    $('alarm').hidden = !m.alarm;
    $('alarm-sim').hidden = !m.simulated;
    // The rule needs two samples 200 ms apart, so a shorter time only means the story plays faster
    // than real life (20x in the demo). Then the number would be misleading: leave it out.
    $('alarm-latency').textContent = m.latency_ms >= 150 ? ` in ${num(m.latency_ms)} ms` : '';
    $('alarm-steps').innerHTML = (m.steps || []).map((s) => `<li>${esc(s)}</li>`).join('');
  },
  actuators: (m) => {
    state.fan = m;
    renderFan();
  },
  ask: (m) => { if (typeof m.note === 'string') showNote(m.note); },      // someone in the room typed a note
  events: (m) => {
    // Old events closed because a new scenario started are bookkeeping, not news for the user
    if (m.reason === 'scenario changed' || (m.scenario && state.scenario && m.scenario !== state.scenario)) return;
    state.events.push(m); renderTimeline(); calmCheck();
  },
  'ai/decision': (m) => {
    state.lastDecision = m;
    // Retained answers from an earlier scenario must never be shown as current advice
    if (m.scenario && state.scenario && m.scenario !== state.scenario) return;
    renderDecision(m);
  },
  'ai/audit': (m) => {
    $('mode').textContent = `AI: ${m.mode}`;
    if (m.mode === 'replay') $('budget').textContent = 'AI budget: not used (replay)';
    else if (m.quota) $('budget').textContent = `AI budget today: ${m.quota.rpd_used} / ${m.quota.rpd_limit}`;
  },
  ledger: (m) => { state.promises.set(m.id, m); renderLedger(m.summary); },
  // retained list of active events: fills the timeline when the page opens mid-story
  active: (m) => {
    if (state.events.length || !Array.isArray(m.active) || (m.scenario && state.scenario && m.scenario !== state.scenario)) return;
    state.events = m.active.map((e) => ({ ...e, state: 'started', ts: m.ts }));
    renderTimeline();
  },
  'camera/snapshot': (m) => {
    $('snap').innerHTML = `<img src="../snapshots/${encodeURIComponent(m.file)}" alt="Latest photo, faces blurred on the device">`;
    $('snap-text').textContent = `Faces blurred on the device: ${m.faces_blurred}. Only this blurred copy exists; no video stream.`;
  },
};
client.on('message', (topic, buf) => {
  const [, room, ...rest] = topic.split('/');
  const kind = rest.join('/');
  let m;
  try { m = JSON.parse(buf.toString()); } catch (err) { return; }   // ignore malformed messages
  if (!m || typeof m !== 'object') return;
  if (topic === AI_SWITCH.state) { ai.show(m); return; }
  if (room === 'building') { if (kind === 'active') renderBuilding(m.active); return; }
  if (kind === 'lab/info') { $('lab-link').hidden = false; return; }   // a test room is running
  noteRoom(room, kind, m);
  if (room !== ROOM_ID || !handlers[kind]) return;
  try { handlers[kind](m); } catch (err) { /* a bad message must not break the page */ }
});

// ---------------- rooms (tabs) and building alerts ----------------
const rooms = new Map();          // room id -> { name, scenario, status, alarm }
const nameOf = (id) => (rooms.get(id) || {}).name || id;
const roomName = () => nameOf(ROOM_ID);
const ai = createAiSwitch(client, ROOM_ID, nameOf);
function noteRoom(id, kind, m) {
  if (!ROOM_RE.test(id)) return;
  const r = rooms.get(id) || { name: id, scenario: null, status: 'WAITING', alarm: false };
  rooms.set(id, r);
  if (kind === 'scenario') {
    if (m.room_name) r.name = String(m.room_name);
    if (m.name !== r.scenario) { r.scenario = m.name; r.status = 'WAITING'; }
  } else if (kind === 'ai/decision' && m.decision && (!m.scenario || m.scenario === r.scenario)) {
    r.status = m.decision.room_status;
  } else if (kind === 'safety') {
    r.alarm = Boolean(m.alarm);
  } else return;
  if (id === ROOM_ID) document.title = `VayuMitra · ${r.name}`;
  renderTabs();
  ai.draw();                        // it shows room names, too
}
function renderTabs() {
  const tabs = [...rooms.entries()].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
  $('rooms').innerHTML = '<a class="room-tab home" href="./">Building</a>' + tabs.map(([id, r]) => {
    const status = r.alarm ? 'HAZARD' : state.gasAlert && LOOKS_FINE.includes(r.status) ? 'CAREFUL' : r.status;
    return `<a class="room-tab" href="room.html?room=${encodeURIComponent(id)}" data-status="${esc(status)}"`
      + `${id === ROOM_ID ? ' aria-current="page"' : ''}><span class="dot"></span>${esc(r.name)}</a>`;
  }).join('');
}
// Alerts that come from OTHER rooms (a gas leak next door) or from several rooms at once (smog)
function renderBuilding(active) {
  const gas = (Array.isArray(active) ? active : []).find((b) => b.type === 'building_gas_alert' && !b.rooms.includes(ROOM_ID));
  const before = state.gasElsewhere;
  state.gasElsewhere = gas ? gas.room_names.join(', ') : null;
  state.gasAlert = (Array.isArray(active) ? active : []).some((b) => b.type === 'building_gas_alert');
  renderTabs();
  if (gas) careful();
  else if (before && !state.alarm) {                                      // over: show the room's own state again
    $('status').dataset.status = 'WAITING';
    clearAnswer();
    if (state.lastDecision && state.lastDecision.scenario === state.scenario) renderDecision(state.lastDecision); else calmCheck();
  }
  renderFan();
  const list = (Array.isArray(active) ? active : [])
    .filter((b) => !(b.type === 'building_gas_alert' && b.rooms.length === 1 && b.rooms[0] === ROOM_ID));
  $('bldg').hidden = !list.length;
  $('bldg').innerHTML = list.map((b) => {
    const here = b.rooms.includes(ROOM_ID) && b.type !== 'building_gas_alert'
      ? `<span class="here">This room is one of ${b.rooms.length}.</span> ` : '';
    return `<div class="bldg-item ${esc(b.severity)}"><p class="bldg-title">Building · ${esc(b.label)}</p>`
      + `<p>${here}${esc(b.summary)} <b>${esc(b.advice)}</b></p></div>`;
  }).join('');
}

// ---------------- ask ----------------
function ask(q) {
  if (!q.trim()) return;
  client.publish(`${ROOM}/ask`, JSON.stringify({ question: q.trim() }));
  const btn = $('ask-form').querySelector('button');
  btn.disabled = true;
  setTimeout(() => { btn.disabled = false; }, 20000);
}
$('ask-form').addEventListener('submit', (e) => { e.preventDefault(); ask($('ask-input').value); $('ask-input').value = ''; });
$('ask-chips').addEventListener('click', (e) => { if (e.target.tagName === 'BUTTON') ask(e.target.textContent); });

// ---------------- a note about the room: something no sensor or fixed rule can know ----------------
const AVOID_WORDS = { fan_on: 'the fan', advise_open_window: 'opening the window', advise_close_window: 'closing the window', advise_ac: 'the AC', advise_break: 'leaving the room' };
function showNote(text, avoid) {
  const words = (avoid || []).map((a) => AVOID_WORDS[a]).filter(Boolean);
  $('note-avoid').textContent = words.length ? ` It avoids: ${words.join(', ')}.` : '';
  $('note-now').hidden = !text;
  $('note-text').textContent = text || '';
}
const sendNote = (note) => { client.publish(`${ROOM}/ask`, JSON.stringify({ note })); showNote(note); };
$('note-form').addEventListener('submit', (e) => { e.preventDefault(); const v = $('note-input').value.trim(); if (v) sendNote(v); $('note-input').value = ''; });
$('note-clear').addEventListener('click', () => sendNote(''));

// ---------------- "Show details" (remembered in this browser) ----------------
function showDetails(on) {
  document.body.classList.toggle('details', on);
  $('more').textContent = on ? 'Hide details' : 'Show details';
  $('more').setAttribute('aria-expanded', String(on));
}
let wantDetails = false;
try { wantDetails = localStorage.getItem('details') === '1'; } catch (err) { /* private window */ }
showDetails(wantDetails);
$('more').addEventListener('click', () => {
  wantDetails = !wantDetails;
  showDetails(wantDetails);
  try { localStorage.setItem('details', wantDetails ? '1' : '0'); } catch (err) { /* private window */ }
});

$('grafana-link').href = `http://${HOST}:3000/d/vayumitra-room1?var-room=${encodeURIComponent(ROOM_ID)}`;
renderTiles();

// ---------------- installable app (PWA) ----------------
// The service worker caches the page shell; the browser then offers "Install". We show our own
// button too, because the browser's install icon is easy to miss.
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  $('install').hidden = false;
});
$('install').addEventListener('click', async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  $('install').hidden = true;
});
window.addEventListener('appinstalled', () => { $('install').hidden = true; });
