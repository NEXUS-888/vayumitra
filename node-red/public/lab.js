// Test Lab page: sends orders to a simulated room (edge/run_lab.py) or to the real board's room
// (edge/board_lab.py) and shows what the real system does.
// What it offers and how it judges a result is in lab-logic.js. Plain JavaScript, no build step.
const HOST = location.hostname || 'localhost';
const ROOM_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const rooms = new Map();        // id -> { name, info, state, aliveAt, real, fan }
let selected = null;            // the room being controlled
let chosen = false;             // picked by hand (before that, the page picks one itself)
let current = null;             // what is playing: { id, title, expected | event, story, seen, alarm, armed, midway }
let gasAlert = null;            // the building-wide gas alert, if there is one
let next = 0;
const results = JSON.parse(sessionStorage.getItem('lab-results') || '{}');
const room = (id) => { if (!rooms.has(id)) rooms.set(id, { name: id }); return rooms.get(id); };
const labRooms = () => [...rooms.keys()].filter((id) => rooms.get(id).info).sort();
const isReal = (id) => Boolean(id && rooms.get(id).real);      // the ESP32 on the desk
const players = () => takingPart(labRooms(), selected, isReal);

// ---------------- sending orders ----------------
const order = (id, msg) => client.publish(`vayumitra/${id}/lab/cmd`, JSON.stringify(msg));
let waiting = {};
let timer = null;
function flush() { if (timer) order(selected, waiting); drop(); }
function drop() { clearTimeout(timer); waiting = {}; timer = null; }    // a new situation replaces unsent changes
// Sliders send at most 6 orders a second; changes made in between are put together
function change(group, key, value) {
  waiting[group] = { ...waiting[group], [key]: value };
  if (timer) return;
  timer = setTimeout(flush, 160);
  current = null;
  drawNow();
}

function situations() {
  const info = selected && rooms.get(selected).info;
  const stories = (info ? info.stories : []).slice().sort((a, b) => titles.indexOf(a.name) - titles.indexOf(b.name))
    .map((s) => ({ id: s.name, title: STORY_TITLES[s.name] || s.name, what: s.description, story: s.name,
      done: (TIMING[s.name] || {}).done, expected: { ...s.expected, fan: (TIMING[s.name] || {}).fan }, order: { play: s.name } }));
  return { stories, extras: EXTRAS.map((x) => ({ ...x, story: 'custom' })), building: BUILDING };
}
const titles = Object.keys(STORY_TITLES);

function play(item) {
  if (!selected) return;
  drop();
  const running = rooms.get(selected).fan;
  current = { ...item, fan0: item.fan, seen: new Set(), alarm: false, fan: false, fanWasOff: !(running && running.fan_on), armed: false, since: Date.now() };
  if (item.event) {
    for (const id of players()) order(id, id === selected ? item.first : item.others);
  } else order(selected, item.order);
  showView();
  drawNow();
  drawLists();
}

// ---------------- what should happen, and what did ----------------
function drawNow() {
  const st = selected && rooms.get(selected).state;
  const box = $('now');
  if (!current) {
    box.dataset.verdict = 'idle';
    $('now-title').textContent = st && st.mode === 'custom' ? 'Your own situation' : st && st.mode === 'live' ? 'Real sensors' : 'Pick a situation';
    $('now-label').textContent = st && st.mode === 'custom' ? st.label : 'What should happen, and what did, shows here.';
    const noticed = [...((selected && rooms.get(selected).noticed) || [])].map((t) => EVENT_NAMES[t] || t);
    $('now-checks').innerHTML = st && st.mode === 'custom'
      ? (noticed.length ? noticed.map((t) => `<li class="done">Noticed: ${esc(t)}</li>`).join('') : '<li>Nothing noticed so far</li>') : '';
    $('now-verdict').textContent = '';
    $('now-wait').textContent = st && st.mode === 'custom' && !noticed.length ? 'A rule waits about 2 room minutes before it speaks up.' : '';
    $('now-bar').hidden = true;
    return;
  }
  const total = current.event ? 30 : (current.minutes || (st && st.minutes) || 30);
  const t = st ? st.t_min : 0;
  const finished = current.armed && t >= total;
  let r;
  if (current.event) {
    const done = current.seen.has(current.event);
    r = judge({ alarm: false, events: [], allowed_events: [current.event], fan: current.fan0 }, { events: [], alarm: false, fan: current.fan, finished });
    r.rows = [{ text: current.result, done }, ...r.rows.filter((x) => x.at !== undefined)];
    r.verdict = r.surprises.length ? 'fail' : r.rows.every((x) => x.done) ? 'pass' : finished ? 'fail' : 'running';
  } else r = judge(current.expected, { events: [...current.seen], alarm: current.alarm, fan: current.fan, finished });
  if (current.midway && r.verdict !== 'running') r.verdict = 'midway';

  box.dataset.verdict = r.verdict;
  $('now-title').textContent = current.title;
  $('now-label').textContent = st && st.waiting ? 'Waiting for the board’s own gas alarm to clear (30 seconds of clean air)' : st && current.armed ? `${st.label} · minute ${Math.floor(Math.min(t, total))} of ${total}` : 'Starting…';
  $('now-bar').hidden = false;
  $('now-bar').firstElementChild.style.width = `${Math.min(100, (100 * (current.armed ? t : 0)) / total)}%`;
  $('now-checks').innerHTML = r.rows
    .map((x) => `<li class="${x.done ? 'done' : ''}">${esc(x.text)}${x.at !== undefined && !x.done ? ` <span class="muted">at about minute ${x.at}</span>` : ''}</li>`).join('');
  // How long to wait, in real seconds at this speed
  const left = r.verdict === 'running' && st && current.armed ? Math.max(0, Math.round(((current.done - t) * 60) / st.speed)) : 0;
  $('now-wait').textContent = left > 2 ? `About ${left < 90 ? `${left} seconds` : `${Math.round(left / 60)} minutes`} to go.${left > 15 && st.speed < 60 ? ' Too slow? Choose speed 60×.' : ''}` : '';
  $('now-verdict').textContent = {
    pass: 'As expected.', running: 'Waiting for this to happen…', midway: 'The page was opened midway. Play it again for a full check.',
    fail: r.surprises.length ? `Not expected: ${r.surprises.map((s) => EVENT_NAMES[s] || s).join(', ')}` : 'It ended without everything above happening.',
  }[r.verdict];
  if (['pass', 'fail'].includes(r.verdict) && results[current.id] !== r.verdict) {
    results[current.id] = r.verdict;
    sessionStorage.setItem('lab-results', JSON.stringify(results));
    drawLists();
  }
}

function drawLists() {
  const s = situations();
  const many = players().length > 1;
  for (const group of ['stories', 'extras', 'building']) {
    $(group).innerHTML = s[group].map((x) => {
      const blocked = !selected || (group === 'building' && !many && x.id !== 'b_gas');
      const mark = { pass: '<i class="pass">✓ as expected</i>', fail: '<i class="fail">differs</i>' }[results[x.id]] || '<i></i>';
      return `<button type="button" class="lab-item" data-id="${esc(x.id)}" ${blocked ? 'disabled' : ''}`
        + ` aria-current="${Boolean(current && current.id === x.id)}"><b>${esc(x.title)}</b>${mark}<span>${esc(x.what)}</span></button>`;
    }).join('');
  }
  $('next').disabled = !selected;
}
const everything = () => { const s = situations(); return [...s.stories, ...s.extras, ...(players().length > 1 ? s.building : [])]; };

// ---------------- rooms, speed, the page on the right ----------------
function drawRooms() {
  const ids = [...rooms.keys()].filter((id) => rooms.get(id).info || rooms.get(id).real).sort();
  $('rooms').innerHTML = ids.map((id) => {
    const r = rooms.get(id);
    return `<button type="button" data-room="${esc(id)}" aria-pressed="${id === selected}" ${r.info ? '' : 'disabled title="This room does not take orders from the Test Lab"'}>${esc(r.name)}</button>`;
  }).join('');
  const st = selected && rooms.get(selected).state;
  const speeds = selected ? rooms.get(selected).info.speeds : [];
  $('speeds').innerHTML = speeds.map((v) => `<button type="button" data-speed="${Number(v)}" aria-pressed="${Boolean(st && st.speed === v)}">${Number(v)}×</button>`).join('');
}
function notice() {
  const alive = selected && Date.now() - (rooms.get(selected).aliveAt || 0) < 6000;
  const text = !selected ? 'No test room is running. Start one with: docker compose -f docker-compose.yml -f docker-compose.lab.yml up -d --build'
    : !alive ? 'This room is not answering. Is its container running?'
      : isReal(selected) ? boardNotice(rooms.get(selected).state)
      : gasAlert ? `Gas alert in ${gasAlert.room_names.join(' and ')}: VayuMitra holds every fan in the building, also a real one.`
        : 'Speed 20× means one real second is 20 seconds in the room.';
  if ($('notice').textContent !== text) $('notice').textContent = text;
}
function showView() {
  const want = current && current.event ? 'index.html?embed=1' : `room.html?embed=1&room=${encodeURIComponent(selected)}`;
  if ($('view').dataset.src !== want) { $('view').dataset.src = want; $('view').src = want; }
}
// The real board first, if it is there: it is the best thing to show
function pickRoom() {
  if (chosen || current) return;
  const ids = labRooms();
  const best = ids.find((id) => isReal(id) && (rooms.get(id).state || {}).board_online) || ids.find((id) => !isReal(id)) || ids[0];
  if (best && best !== selected) select(best);
}
function drawOptions() {        // the real board has its own fan and buzzer, so nothing to copy
  $('options').hidden = isReal(selected);
  const st = selected && rooms.get(selected).state;
  $('live').hidden = !(isReal(selected) && st && st.mode !== 'live');
}
function select(id) {
  flush();                      // unsent changes belong to the room we are leaving
  selected = id;
  current = null;
  buildFields();
  drawRooms(); drawLists(); drawNow(); showView(); syncFields(); copyFan(); drawFan(); drawOptions(); notice();
}

// ---------------- the fans: this room's, and the real one that can copy it ----------------
const realRoom = () => [...rooms.keys()].find((id) => rooms.get(id).real) || null;
function copyFan() {              // tell each test room whether the real fan copies it (only the chosen one may)
  if (!selected) return;
  for (const id of labRooms()) if (!isReal(id)) order(id, { act_on: id === selected && $('copy-fan').checked ? realRoom() : null });
}
function drawFan() {
  const r = selected && rooms.get(selected);
  const real = realRoom() && rooms.get(realRoom());
  $('fans').hidden = !(r && r.fan);
  if (!r || !r.fan) return;
  const why = [...(r.noticed || [])].map((t) => FAN_WHY[t]).find(Boolean);
  $('fan-sim').textContent = r.fan.fan_locked ? `${r.fan.fan_on ? 'On' : 'Off'}, locked by the gas alarm` : r.fan.fan_on ? 'On' : why ? `Off: ${why}` : 'Off';
  $('fan-sim').className = r.fan.fan_on ? 'on' : '';
  $('fan-real-row').hidden = !real;
  $('fan-sim-row').hidden = isReal(selected);
  if (!real) return;
  const online = real.boardOnline !== false && real.fan;
  const reason = isReal(selected) && why && !real.fan.fan_on ? `: ${why}` : '';
  $('fan-real').textContent = !online ? 'The board is offline' : `${real.fan.fan_on ? 'On' : 'Off'}${real.fan.fan_locked ? ', locked by its own gas alarm' : reason}`;
  $('fan-real').className = online && real.fan.fan_on ? 'on' : '';
}
// The simulated buzzer beeps on this computer. The real one is only for real gas.
let audio = null;
setInterval(() => {
  const r = selected && rooms.get(selected);
  if (!r || r.real || !r.fan || !r.fan.buzzer || !$('beep').checked || !audio || Date.now() - (r.aliveAt || 0) > 6000) return;
  const tone = audio.createOscillator(); const volume = audio.createGain();
  tone.type = 'square'; tone.frequency.value = 2300; volume.gain.value = 0.05;
  tone.connect(volume).connect(audio.destination);
  tone.start(); tone.stop(audio.currentTime + 0.18);
}, 500);
document.addEventListener('pointerdown', () => { audio = audio || new AudioContext(); });   // browsers need a click first

// ---------------- set values yourself ----------------
const FAULTS = { co2: 'CO₂ sensor', temp: 'Temperature sensor', rh: 'Humidity sensor', pm25: 'Dust sensor' };
const SWITCHES = { window: 'Window open', cooking: 'Cooking', fire: 'Pan fire' };
function field(group, f, [min, max]) {
  const id = `${group}-${f.key}`;
  const show = f.show ? `<output id="${id}-n"></output>` : `<input type="number" id="${id}-n" min="${min}" max="${max}" step="${f.step}" aria-label="${esc(f.label)}">`;
  const label = group === 'hold' ? `<label><input type="checkbox" id="${id}-on">${esc(f.label)}</label>` : `<label for="${id}">${esc(f.label)}</label>`;
  return `<div class="lab-field"><div class="head">${label}<span class="val">${show} ${esc(f.unit)}</span></div>`
    + `<input type="range" id="${id}" min="${min}" max="${max}" step="${f.step}" aria-label="${esc(f.label)}">`
    + `${f.hint ? `<p class="hint">${esc(f.hint)}</p>` : ''}</div>`;
}
function buildFields() {
  const info = rooms.get(selected).info;
  $('hold').innerHTML = HOLD_FIELDS.map((f) => field('hold', f, info.hold_limits[f.key])).join('');
  $('set').innerHTML = SET_FIELDS.map((f) => field('set', f, info.set_limits[f.key])).join('');
  $('switches').innerHTML = Object.entries(SWITCHES).map(([k, t]) => `<label><input type="checkbox" id="sw-${k}">${t}</label>`).join('');
  $('faults').innerHTML = Object.entries(FAULTS).map(([k, t]) => `<label>${t}<select id="fault-${k}"><option value="">fine</option><option value="freeze">frozen</option><option value="spike">one wrong value</option></select></label>`).join('');

  for (const [group, list] of [['hold', HOLD_FIELDS], ['set', SET_FIELDS]]) {
    for (const f of list) {
      const slider = $(`${group}-${f.key}`); const box = $(`${group}-${f.key}-n`); const on = $(`${group}-${f.key}-on`);
      const send = (v) => {
        if (!Number.isFinite(v)) return;
        slider.value = v; box.value = f.show ? f.show(Number(slider.value)) : Number(slider.value);
        if (on) on.checked = true;                       // moving a slider forces the value at once
        change(group, f.key, Number(slider.value));
      };
      if (group === 'hold') { slider.value = f.start; box.value = f.start; }
      slider.addEventListener('input', () => send(Number(slider.value)));
      const typed = () => send(box.value === '' ? NaN : Number(box.value));
      if (!f.show) {
        box.addEventListener('change', typed);
        box.addEventListener('keydown', (e) => { if (e.key === 'Enter') typed(); });    // also when the number is unchanged
      }
      if (on) on.addEventListener('change', () => (on.checked ? send(Number(slider.value)) : change('hold', f.key, null)));
    }
  }
  for (const k of Object.keys(SWITCHES)) $(`sw-${k}`).addEventListener('change', (e) => change('set', k, e.target.checked));
  for (const k of Object.keys(FAULTS)) {
    $(`fault-${k}`).addEventListener('change', () => change('set', 'faults',
      Object.fromEntries(Object.keys(FAULTS).map((s) => [s, $(`fault-${s}`).value]).filter(([, v]) => v))));
  }
}
// Show the room's own values, except in the control being used right now
function syncFields() {
  const st = selected && rooms.get(selected).state;
  if (!st || timer) return;
  const busy = (el) => el === document.activeElement && el.type !== 'checkbox';
  for (const f of SET_FIELDS) {
    const slider = $(`set-${f.key}`); const box = $(`set-${f.key}-n`);
    if (busy(slider) || busy(box)) continue;
    slider.value = st.values[f.key]; box.value = f.show ? f.show(st.values[f.key]) : st.values[f.key];
  }
  for (const f of HOLD_FIELDS) {
    const slider = $(`hold-${f.key}`); const box = $(`hold-${f.key}-n`);
    const held = st.hold[f.key];
    $(`hold-${f.key}-on`).checked = held !== undefined;
    if (held !== undefined && !busy(slider) && !busy(box)) { slider.value = held; box.value = held; }
  }
  for (const k of Object.keys(SWITCHES)) $(`sw-${k}`).checked = st.values[k];
  for (const k of Object.keys(FAULTS)) if (!busy($(`fault-${k}`))) $(`fault-${k}`).value = (st.values.faults || {})[k] || '';
}

// ---------------- the fan test ----------------
function tryFan(on) {
  const r = rooms.get(selected);
  const locked = r.fan && r.fan.fan_locked;
  if (gasAlert && !locked) {      // same rule as node-red/lib/policy.js: no switching anywhere
    $('fan-result').textContent = `Held: gas alert in ${gasAlert.room_names.join(' and ')}. VayuMitra sends no fan command to any room.`;
    return;
  }
  client.publish(`vayumitra/${selected}/cmd/fan`, JSON.stringify({ on, duration_min: 10, source: 'test_lab' }));
  $('fan-result').textContent = 'Asking the device…';
  setTimeout(() => {
    const f = r.fan || {};
    $('fan-result').textContent = f.fan_locked ? `Refused. The gas alarm has locked the fan, so it stays ${f.fan_on ? 'on' : 'off'}.`
      : f.fan_on === on ? `Done: the fan is ${on ? 'on for 10 minutes' : 'off'}.` : 'No answer from the device.';
  }, 1200);
}

// ---------------- messages from the system ----------------
const handlers = {
  scenario: (id, m) => { const r = room(id); if (m.room_name) r.name = String(m.room_name); r.real = m.source === 'esp32'; drawRooms(); copyFan(); drawOptions(); },
  'lab/info': (id, m) => {
    const first = !room(id).info;
    room(id).info = m; room(id).name = String(m.room_name || id);
    if (first) { drawRooms(); pickRoom(); drawLists(); }
  },
  'lab/state': (id, m, live) => {
    const r = room(id);
    const before = r.state;
    r.state = m;
    if (live) r.aliveAt = Date.now();
    if (m.real_board) r.real = true;
    if (!chosen) pickRoom();
    if (id !== selected) return;
    drawOptions();
    if (m.mode === 'live' && current && current.armed) { current = null; drawLists(); }    // it ended by itself
    if (!before || before.speed !== m.speed) drawRooms();
    if (current && !current.armed && hasBegun(m, current)) current.armed = true;
    if (!current && m.mode === 'story' && !before) {        // the page was opened while a story plays
      const item = situations().stories.find((s) => s.id === m.story);
      if (item && m.story !== 'normal_day') { current = { ...item, seen: new Set(), alarm: false, fan: false, armed: true, midway: true }; drawLists(); }
    }
    syncFields();
    drawNow();
  },
  // What is active right now in this room, for "Your own situation"
  active: (id, m) => {
    if (!Array.isArray(m.active)) return;
    room(id).noticed = new Set(m.active.map((e) => e.type));
    if (id === selected && !current) drawNow();
    drawFan();
  },
  events: (id, m) => {
    const now = room(id).noticed || (room(id).noticed = new Set());
    if (m.state === 'ended') now.delete(m.type); else now.add(m.type);
    if (id === selected && !current) drawNow();
    if (id !== selected || !current || !current.armed || current.event || m.scenario !== current.story) return;
    if (m.state === 'started') { current.seen.add(m.type); drawNow(); }
  },
  safety: (id, m) => { if (id === selected && current && current.armed && m.alarm) { current.alarm = true; drawNow(); } },
  actuators: (id, m) => {
    room(id).fan = m;
    // A real fan may still run for a moment from before: it counts once it was seen off
    if (id === selected && current && !m.fan_on) current.fanWasOff = true;
    if (id === selected && current && current.armed && m.fan_on && (!isReal(id) || current.fanWasOff)) current.fan = true;
    drawFan();
  },
  node: (id, m) => { room(id).boardOnline = m.online === true; drawFan(); },
};
const client = mqtt.connect(location.protocol === 'https:' ? `wss://${HOST}:8884` : `ws://${HOST}:9001`, { clientId: `lab-${Math.random().toString(16).slice(2, 8)}`, reconnectPeriod: 2000 });
const ai = createAiSwitch(client, null, (id) => (rooms.get(id) || {}).name || id);
client.on('connect', () => {
  $('conn').textContent = 'live';
  $('conn').className = 'chip ok';
  client.subscribe(['vayumitra/+/lab/state', 'vayumitra/+/lab/info', 'vayumitra/+/scenario', 'vayumitra/+/events', 'vayumitra/+/active', 'vayumitra/+/safety',
    'vayumitra/+/actuators', 'vayumitra/+/node', 'vayumitra/building/active', 'vayumitra/building/events', AI_SWITCH.state]);
});
client.on('close', () => { $('conn').textContent = 'offline'; $('conn').className = 'chip bad'; });
client.on('message', (topic, buf, packet) => {
  const [, id, ...rest] = topic.split('/');
  const kind = rest.join('/');
  let m;
  try { m = JSON.parse(buf.toString()); } catch (err) { return; }
  if (!m || typeof m !== 'object') return;
  if (topic === AI_SWITCH.state) { ai.show(m); return; }
  if (id === 'building') {
    if (kind === 'active' && Array.isArray(m.active)) { gasAlert = m.active.find((b) => b.type === 'building_gas_alert') || null; notice(); }
    // Only alerts that start after the click count, not one left over from the last situation
    if (kind === 'events' && m.state === 'started' && current && current.event && Date.now() - current.since > 500) { current.seen.add(m.type); drawNow(); }
    return;
  }
  if (!ROOM_RE.test(id) || !handlers[kind]) return;
  try { handlers[kind](id, m, !packet.retain); } catch (err) { /* a bad message must not break the page */ }
});

// ---------------- clicks ----------------
for (const group of ['stories', 'extras', 'building']) {
  $(group).addEventListener('click', (e) => {
    const b = e.target.closest('[data-id]');
    const item = b && situations()[group].find((x) => x.id === b.dataset.id);
    if (item) { next = everything().findIndex((x) => x.id === item.id) + 1; play(item); }
  });
}
$('next').addEventListener('click', () => { const all = everything(); play(all[next % all.length]); next += 1; });
$('rooms').addEventListener('click', (e) => { const b = e.target.closest('[data-room]'); if (b) { chosen = true; select(b.dataset.room); } });
$('live').addEventListener('click', () => { drop(); order(selected, { live: true }); current = null; showView(); drawLists(); drawNow(); });
$('speeds').addEventListener('click', (e) => { const b = e.target.closest('[data-speed]'); if (b) for (const id of labRooms()) order(id, { speed: Number(b.dataset.speed) }); });
$('reset').addEventListener('click', () => { drop(); for (const id of labRooms()) order(id, isReal(id) ? { live: true } : { play: 'normal_day' }); current = null; showView(); drawLists(); drawNow(); });
$('copy-fan').addEventListener('change', copyFan);
$('camera-send').addEventListener('click', () => { const n = Number($('camera').value); if (Number.isInteger(n)) { current = null; order(selected, { camera_people: n }); } });
$('fan-on').addEventListener('click', () => tryFan(true));
$('fan-off').addEventListener('click', () => tryFan(false));
for (const [tab, other] of [['play', 'values'], ['values', 'play']]) {
  $(`t-${tab}`).addEventListener('click', () => {
    $(`p-${tab}`).hidden = false; $(`p-${other}`).hidden = true;
    $(`t-${tab}`).setAttribute('aria-selected', 'true'); $(`t-${other}`).setAttribute('aria-selected', 'false');
  });
}
drawLists();
setInterval(notice, 1000);
setTimeout(notice, 2500);
