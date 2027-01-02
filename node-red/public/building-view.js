// VayuMitra building overview: one card per room (worst first), and building-level alerts that
// look ACROSS rooms (node-red/lib/building.js). Rooms appear as soon as their device reports.
// Plain JavaScript, no build step. Click a card to open that room's copilot.
const HOST = location.hostname || 'localhost';
if (new URLSearchParams(location.search).has('embed')) document.body.classList.add('embed');   // shown inside the Test Lab page
const BROKER = location.protocol === 'https:' ? `wss://${HOST}:8884` : `ws://${HOST}:9001`;   // 8884 = mosquitto/production
const ROOM_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (x, d = 0) => (typeof x === 'number' && Number.isFinite(x)
  ? x.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : '–');
const clock = (ts) => (ts ? new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');

const STATUS_WORD = { GOOD: 'Good', STUFFY: 'Stuffy', UNCOMFORTABLE: 'Uncomfortable', HAZARD: 'Hazard',
  SENSOR_FAULT: 'Sensor fault', WAITING: 'Listening', OFFLINE: 'Offline', CLEAR: 'All clear', CAREFUL: 'Take care' };
const RANK = { HAZARD: 5, OFFLINE: 4.5, SENSOR_FAULT: 4, UNCOMFORTABLE: 3, CAREFUL: 2.5, STUFFY: 2, WAITING: 1, GOOD: 0, CLEAR: 0 };

const rooms = new Map();   // id -> room card state
const OFFLINE_AFTER_MS = 60000;   // no readings for a minute = the device is probably off
const pageOpened = Date.now();
let active = [];           // building events active now
const log = [];

function room(id) {
  if (!rooms.has(id)) {
    rooms.set(id, { id, name: id, scenario: null, label: '', act: null, actLabel: '', status: 'WAITING', headline: '',
      tel: {}, alarm: false, fanOn: false, fanLocked: false, events: new Map(), decidedAt: null });
  }
  return rooms.get(id);
}

// ---------------- render ----------------
const silentFor = (r) => Date.now() - (r.seenAt || pageOpened);
// a gas alarm always shows first; then a device that stopped sending readings
// No AI answer yet but readings arrive and the rules found nothing wrong: that is good news, say so
// A gas alarm in another room: no room may look like "all clear" then
const gasAlert = () => active.find((b) => b.type === 'building_gas_alert');
const statusOf = (r) => { const s = ownStatus(r); return gasAlert() && ['GOOD', 'CLEAR', 'WAITING'].includes(s) ? 'CAREFUL' : s; };
const ownStatus = (r) => (r.alarm ? 'HAZARD' : silentFor(r) > OFFLINE_AFTER_MS ? 'OFFLINE'
  : r.status === 'WAITING' && r.seenAt && !r.events.size ? 'CLEAR' : r.status);

function card(r) {
  const st = statusOf(r);
  const t = r.tel;
  const evs = [...r.events.values()];
  const fan = r.fanLocked ? `Fan LOCKED (${r.fanOn ? 'on' : 'off'})` : r.fanOn ? 'Fan on' : 'Fan off';
  const held = !r.fanLocked && active.some((b) => b.type === 'building_gas_alert') ? ' · held (building alert)' : '';
  return `<a class="b-card" href="room.html?room=${encodeURIComponent(r.id)}" data-status="${esc(st)}">`
    + `<div class="b-head"><span class="b-name">${esc(r.name)}</span></div>`
    + `<div class="b-status">${esc(STATUS_WORD[st] || st)}</div>`
    + `<p class="b-headline">${esc(r.alarm ? 'Gas alarm on the device: leave the room'
      : st === 'OFFLINE' ? `No readings for ${Math.round(silentFor(r) / 60000)} min: check the device and its network`
        : st === 'CAREFUL' ? `Its own air is fine, but there is a gas alarm: ${gasAlert().room_names.join(', ')}`
        : st === 'CLEAR' ? 'The rules see no problem. The AI is asked only when something changes.'
          : r.headline || (r.seenAt ? 'Something changed: waiting for the checked AI answer' : 'Waiting for the first readings from the device'))}</p>`
    + '<dl class="b-nums">'
    + `<div><dt>CO₂</dt><dd>${num(t.co2_ppm)}<small> ppm</small></dd></div>`
    + `<div><dt>Temp</dt><dd>${num(t.temp_c, 1)}<small> °C</small></dd></div>`
    + `<div><dt>PM2.5</dt><dd>${num(t.pm25)}<small> µg/m³</small></dd></div>`
    + `<div><dt>Noise</dt><dd>${num(t.noise_db)}<small> dBA</small></dd></div>`
    + '</dl>'
    + `<p class="b-events">${evs.map((e) => `<span class="b-ev ${esc(e.severity)}">${esc(e.label)}</span>`).join('')}</p>`
    + `<p class="b-foot"><span>${esc(fan)}${held}</span><span>${t.source === 'esp32' ? (t.lab ? 'real ESP32 · Test Lab, simulated readings' : 'real ESP32 · CO₂ + PM2.5 simulated') : !r.seenAt ? 'no readings yet' : `${esc((r.scenario || '').replace(/_/g, ' '))} (simulated)`}</span></p>`
    + '</a>';
}

function render() {
  const list = [...rooms.values()].sort((a, b) => (RANK[statusOf(b)] - RANK[statusOf(a)]) || a.id.localeCompare(b.id, undefined, { numeric: true }));
  $('grid').innerHTML = list.map(card).join('') || '<p class="muted">No rooms yet. Start an edge device (docker compose up -d).</p>';
  const counts = {};
  for (const r of list) counts[statusOf(r)] = (counts[statusOf(r)] || 0) + 1;
  const parts = ['HAZARD', 'OFFLINE', 'SENSOR_FAULT', 'UNCOMFORTABLE', 'CAREFUL', 'STUFFY', 'GOOD', 'CLEAR', 'WAITING']
    .filter((s) => counts[s]).map((s) => `<span class="b-pill" data-status="${s}">${counts[s]} ${STATUS_WORD[s].toLowerCase()}</span>`);
  $('count').innerHTML = list.length ? `<b>${list.length} room${list.length === 1 ? '' : 's'}</b> ${parts.join(' ')}` : 'Waiting for the rooms to report…';
  const lead = list.find((r) => r.act);
  $('act').textContent = lead ? `Demo story, act ${lead.act} of ${lead.acts}: ${lead.actLabel}` : '';
}

function renderAlerts() {
  $('alerts').innerHTML = active.map((b) => `<div class="b-alert ${esc(b.severity)}">`
    + `<p class="b-alert-title">${esc(b.label)} <span>${esc(b.room_names.join(' · '))}</span></p>`
    + `<p>${esc(b.summary)}</p><p class="b-advice">${esc(b.advice)}</p></div>`).join('');
}

// Only the web demo jumps in time: it then sends everything up to that moment again
window.addEventListener('recording-jump', () => { log.length = 0; renderLog(); });
// Newest last, in the order they arrive (the simulated rooms' clocks run fast, so times don't sort).
// A message can come twice (a reconnect): take the old copy out first.
function addToLog(list, m) {
  const old = list.findIndex((e) => e.id === m.id && e.state === m.state && e.ts === m.ts);
  if (old >= 0) list.splice(old, 1);
  list.push(m);
}
function renderLog() {
  $('log').innerHTML = log.slice(-20).reverse().map((e) => `<li class="${esc(e.state)} ${esc(e.severity)}">`
    + `<span class="t">${clock(e.ts)}</span> <span class="ev">${esc(e.label)}</span> · ${e.state === 'ended' ? 'over' : e.state === 'updated' ? 'now in ' + esc(e.room_names.join(', ')) : 'started'}`
    + (e.state === 'started' ? `<br><span class="muted">${esc(e.summary)}</span>` : '') + '</li>').join('') || '<li class="muted">Nothing yet</li>';
}

// ---------------- MQTT ----------------
const handlers = {
  scenario: (r, m) => {
    if (m.room_name) r.name = String(m.room_name);
    if (m.name !== r.scenario) { r.scenario = m.name; r.status = 'WAITING'; r.headline = ''; r.events.clear(); }
    r.label = m.label || '';
    r.act = m.act || null;
    r.acts = m.acts || null;
    r.actLabel = m.act_label || '';
  },
  telemetry: (r, m) => { r.tel = m; r.seenAt = Date.now(); },
  safety: (r, m) => { r.alarm = Boolean(m.alarm); },
  actuators: (r, m) => { r.fanOn = Boolean(m.fan_on); r.fanLocked = Boolean(m.fan_locked); },
  'ai/decision': (r, m) => {
    if (!m.decision || (m.scenario && r.scenario && m.scenario !== r.scenario)) return;   // an old story's answer
    r.status = m.decision.room_status;
    r.headline = m.decision.headline;
  },
  'ai/audit': (r, m) => {
    $('mode').textContent = `AI: ${m.mode}`;
    if (m.mode === 'replay') $('budget').textContent = 'AI budget: not used (replay)';
    else if (m.quota) $('budget').textContent = `AI budget today: ${m.quota.rpd_used} / ${m.quota.rpd_limit}`;
  },
  active: (r, m) => {               // retained snapshot: what is active right now
    if (!Array.isArray(m.active) || (m.scenario && r.scenario && m.scenario !== r.scenario)) return;
    r.events = new Map(m.active.map((e) => [e.type, e]));
  },
  events: (r, m) => {
    if (m.scenario && r.scenario && m.scenario !== r.scenario) return;
    if (m.state === 'ended') r.events.delete(m.type); else r.events.set(m.type, m);
  },
};

const client = mqtt.connect(BROKER, { clientId: `building-${Math.random().toString(16).slice(2, 8)}`, reconnectPeriod: 2000 });
client.on('connect', () => {
  $('conn').textContent = 'live';
  $('conn').className = 'chip ok';
  client.subscribe(['vayumitra/+/scenario', 'vayumitra/+/telemetry', 'vayumitra/+/safety', 'vayumitra/+/actuators',
    'vayumitra/+/ai/decision', 'vayumitra/+/ai/audit', 'vayumitra/+/events', 'vayumitra/+/active', 'vayumitra/building/#', 'vayumitra/+/lab/info']);
});
client.on('close', () => { $('conn').textContent = 'offline'; $('conn').className = 'chip bad'; });

const ai = createAiSwitch(client, null, (id) => (rooms.get(id) || {}).name || id);
let dirty = false;
client.on('message', (topic, buf) => {
  const [, id, ...rest] = topic.split('/');
  const kind = rest.join('/');
  let m;
  try { m = JSON.parse(buf.toString()); } catch (err) { return; }
  if (!m || typeof m !== 'object') return;
  if (topic === AI_SWITCH.state) { ai.show(m); return; }
  if (id === 'building') {
    if (kind === 'active' && Array.isArray(m.active)) { active = m.active; renderAlerts(); }
    if (kind === 'events' && m.type) { addToLog(log, m); renderLog(); }
    dirty = true;
    return;
  }
  if (kind === 'lab/info') { $('lab-link').hidden = false; return; }   // a test room is running
  if (!ROOM_RE.test(id) || !handlers[kind]) return;
  try { handlers[kind](room(id), m); dirty = true; } catch (err) { /* ignore a bad message */ }
});
// Redraw at most 4 times a second, however many rooms are talking
setInterval(() => { if (dirty) { dirty = false; render(); } }, 250);
setInterval(() => { dirty = true; }, 5000);     // so a device that went quiet shows as offline

$('grafana-link').href = `http://${HOST}:3000/d/vayumitra-room1`;
render();

// ---------------- installable app (PWA), same as the room page ----------------
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; $('install').hidden = false; });
$('install').addEventListener('click', async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  $('install').hidden = true;
});
window.addEventListener('appinstalled', () => { $('install').hidden = true; });
