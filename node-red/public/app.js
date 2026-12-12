// VayuMitra Copilot UI. Subscribes to the private MQTT broker over WebSockets and renders
// live readings, the checked AI answer (with traceable numbers), the Promise Ledger and events.
// Plain JavaScript, no build step.
const ROOM = 'vayumitra/room1';
const HOST = location.hostname || 'localhost';
const BROKER = `ws://${HOST}:9001`;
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
  outdoor_pollution: ['Should I open the window for fresh air?'],
  sensor_fault: ['Can I trust the CO2 reading?'],
};
const STATUS_WORD = { GOOD: 'Good', STUFFY: 'Stuffy', UNCOMFORTABLE: 'Uncomfortable', HAZARD: 'Hazard', SENSOR_FAULT: 'Sensor fault' };
const ACTION_TEXT = {
  fan_on: (a) => `Exhaust fan ON for ${a.duration_min} min`,
  fan_off: () => 'Exhaust fan OFF',
  advise_open_window: () => 'Open the window',
  advise_close_window: () => 'Close the window',
  advise_ac: (a) => `Use the AC: ${a.mode === 'dry' ? 'dry mode' : 'cool'} at ${a.setpoint_c} °C`,
  advise_leave_room: () => 'Leave the room now',
  advise_check_sensor: () => 'Check the sensor',
  no_action: () => 'No action needed',
};

const state = { simNowS: 0, scenario: null, tel: {}, feat: {}, gas: null, alarm: false, promises: new Map(), events: [] };

// ---------------- tiles ----------------
const arrow = (slope, flat) => (slope > flat ? '↑' : slope < -flat ? '↓' : '→');
const TILES = [
  { id: 'co2', label: 'CO₂', unit: 'ppm', v: () => state.tel.co2_ppm, d: 0,
    sub: () => (state.feat.occ_co2 !== undefined ? `≈ ${state.feat.occ_co2} people (from CO₂)` : ''),
    trend: () => state.feat.co2_slope, flat: 2, warn: (v) => v >= 1000, bad: (v) => v >= 1500 },
  { id: 'temp', label: 'Temperature', unit: '°C', v: () => state.tel.temp_c, d: 1,
    sub: () => (state.feat.heat_index_c !== undefined ? `feels like ${num(state.feat.heat_index_c, 1)} °C` : ''),
    trend: () => state.feat.temp_slope, flat: 0.3, warn: () => state.feat.heat_index_c >= 30, bad: () => state.feat.heat_index_c >= 40 },
  { id: 'rh', label: 'Humidity', unit: '%', v: () => state.tel.rh_pct, d: 0,
    sub: () => (state.feat.dew_point_c !== undefined ? `dew point ${num(state.feat.dew_point_c, 1)} °C` : ''),
    trend: () => state.feat.rh_slope, flat: 0.5, warn: () => state.feat.dew_point_c >= 20 },
  { id: 'pm', label: 'PM2.5', unit: 'µg/m³', v: () => state.tel.pm25, d: 0,
    sub: () => (state.tel.pm10 !== undefined ? `PM10 ${num(state.tel.pm10)} · limit 60` : ''),
    trend: () => state.feat.pm25_slope, flat: 1, warn: (v) => v >= 60, bad: (v) => v >= 150 },
  { id: 'noise', label: 'Noise', unit: 'dBA', v: () => state.tel.noise_db, d: 0,
    sub: () => (state.feat.occ_voice ? `voices: ${state.feat.occ_voice.replace('_', ' ')}` : ''),
    trend: () => 0, flat: 1, warn: () => state.feat.noise_avg5 >= 55 },
  { id: 'gas', label: 'Gas (MQ-2)', unit: 'Rs/R0', v: () => state.gas, d: 2,
    sub: () => 'lower = more gas · alarm < 0.8', trend: () => -(state.feat.gas_slope || 0), flat: 0.1,
    warn: (v) => v < 8.5, bad: (v) => v < 0.8 || state.alarm },
];
function renderTiles() {
  $('tiles').innerHTML = TILES.map((t) => {
    const v = t.v();
    const cls = typeof v === 'number' ? (t.bad && t.bad(v) ? 'bad' : t.warn && t.warn(v) ? 'warn' : '') : '';
    const tr = t.trend();
    return `<div class="tile ${cls}"><div class="label"><span>${t.label}</span>`
      + `<span class="trend">${typeof tr === 'number' ? arrow(tr, t.flat) : ''}</span></div>`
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
  const badge = (ok, label) => `<span class="badge ${ok ? '' : 'fail'}">${ok ? '✓' : '✗'} ${label}</span>`;
  $('badges').innerHTML = badge(c.schema, 'Schema') + badge(c.grounding, 'Grounded') + badge(c.policy, 'Safe')
    + `<span class="badge neutral">${m.source === 'fallback' ? 'rule-based fallback' : m.source === 'replay' ? 'real Gemini · replayed' : 'live Gemini'}</span>`;
  const auto = d.actions.filter((a) => a.type === 'fan_on' || a.type === 'fan_off');
  const advice = d.actions.filter((a) => !(a.type === 'fan_on' || a.type === 'fan_off'));
  const li = (a) => `<li><b>${esc((ACTION_TEXT[a.type] || (() => a.type))(a))}</b><span>${esc(a.reason)}</span></li>`;
  $('auto-actions').innerHTML = auto.length ? auto.map(li).join('') : '<li class="muted">Nothing switched</li>';
  $('advice-actions').innerHTML = advice.length ? advice.map(li).join('') : '<li class="muted">No advice</li>';
  const why = m.trigger.kind === 'question' ? `Question: “${esc(m.trigger.question)}”`
    : `Trigger: ${m.trigger.changes.map((x) => `${x.type.replace(/_/g, ' ')} ${x.state}`).join(', ')}`;
  const lat = m.gemini_latency_ms ? ` · Gemini ${num(m.gemini_latency_ms / 1000, 1)} s` : '';
  $('source').innerHTML = `${why} · ${m.model ? esc(m.model) : 'no model'}${lat} · ${clock(m.ts)}`;
  if (m.trigger.kind === 'question') { $('ask-form').querySelector('button').disabled = false; }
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
      ? `Promises kept: <b>${summary.kept} of ${tested}</b> (${summary.accuracy_pct}%)${summary.not_followed ? ` · ${summary.not_followed} advice not followed` : ''}`
      : `${summary.made} promise${summary.made === 1 ? '' : 's'} made, waiting for the check`;
  }
  const items = [...state.promises.values()].reverse();
  $('ledger').innerHTML = items.map((p) => {
    const open = p.status === 'open';
    const progress = open ? Math.max(0, Math.min(1, (state.simNowS - p.made_s) / (p.due_s - p.made_s))) : 1;
    const verdict = open ? `due in ${Math.max(0, Math.ceil((p.due_s - state.simNowS) / 60))} min`
      : { kept: 'KEPT', broken: 'BROKEN', not_followed: 'NOT FOLLOWED' }[p.status];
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
    + `<span class="t">${clock(e.ts)}</span> <span class="ev">${esc(e.label)}</span> · ${esc(e.state)}`
    + (e.state !== 'ended' ? ` · ${esc(e.confidence)} confidence<br><span class="muted">${esc(e.summary)}</span>` : ` <span class="muted">(${esc(e.reason || '')})</span>`)
    + '</li>').join('') || '<li class="muted">No events yet</li>';
}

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
  $('explanation').textContent = 'No AI answer yet. The AI is called only when something changes.';
  $('badges').innerHTML = '';
  $('auto-actions').innerHTML = '<li class="muted">Nothing yet</li>';
  $('advice-actions').innerHTML = '<li class="muted">Nothing yet</li>';
  $('source').textContent = '';
  const chips = QUESTIONS[name] || [];
  $('ask-chips').innerHTML = chips.map((q) => `<button type="button">${esc(q)}</button>`).join('');
}

// ---------------- MQTT ----------------
const client = mqtt.connect(BROKER, { clientId: `copilot-${Math.random().toString(16).slice(2, 8)}`, reconnectPeriod: 2000 });
client.on('connect', () => {
  $('conn').textContent = 'live';
  $('conn').className = 'chip ok';
  client.subscribe(`${ROOM}/#`);
});
client.on('close', () => { $('conn').textContent = 'offline'; $('conn').className = 'chip bad'; });

const handlers = {
  scenario: (m) => {
    if (m.name !== state.scenario) resetForScenario(m.name, m.label);
    $('scenario').textContent = `Scenario: ${m.name.replace(/_/g, ' ')} · ${m.label} (simulated)`;
  },
  telemetry: (m) => { state.tel = m; renderTiles(); },
  features: (m) => {
    if (m.scenario && m.scenario !== state.scenario) {          // page opened mid-scenario
      resetForScenario(m.scenario, 'Listening to the room');
      $('scenario').textContent = `Scenario: ${m.scenario.replace(/_/g, ' ')} (simulated)`;
    }
    state.feat = m; state.simNowS = Date.parse(m.ts) / 1000; renderTiles(); renderLedger();
  },
  gas: (m) => { state.gas = m.gas_rs_r0; state.alarm = m.alarm; renderTiles(); },
  safety: (m) => {
    $('alarm').hidden = !m.alarm;
    $('alarm-latency').textContent = num(m.latency_ms, 1);
    $('alarm-steps').innerHTML = (m.steps || []).map((s) => `<li>${esc(s)}</li>`).join('');
  },
  actuators: (m) => {
    $('fan').className = `fan ${m.fan_locked ? 'locked' : m.fan_on ? 'on' : ''}`;
    $('fan-text').textContent = m.fan_locked ? `Fan LOCKED (${m.fan_on ? 'on' : 'off'})` : m.fan_on ? 'Fan ON' : 'Fan off';
  },
  events: (m) => { state.events.push(m); renderTimeline(); },
  'ai/decision': renderDecision,
  'ai/audit': (m) => {
    $('mode').textContent = `AI: ${m.mode}`;
    if (m.quota) $('budget').textContent = `AI budget today: ${m.quota.rpd_used} / ${m.quota.rpd_limit}`;
  },
  ledger: (m) => { state.promises.set(m.id, m); renderLedger(m.summary); },
  'camera/snapshot': (m) => {
    $('snap').innerHTML = `<img src="/snapshots/${encodeURIComponent(m.file)}" alt="Latest photo, faces blurred on the device">`;
    $('snap-text').textContent = `Faces blurred on the device: ${m.faces_blurred}. Only this blurred copy exists; no video stream.`;
  },
};
client.on('message', (topic, buf) => {
  const kind = topic.slice(ROOM.length + 1);
  const h = handlers[kind];
  if (!h) return;
  try { h(JSON.parse(buf.toString())); } catch (err) { /* ignore malformed messages */ }
});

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

$('grafana-link').href = `http://${HOST}:3000/d/vayumitra-room1`;
renderTiles();
