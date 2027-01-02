// VayuMitra web demo player. It stands in for mqtt.js: the Copilot pages are UNCHANGED, but instead
// of a live broker they receive a recording of the real stack's MQTT traffic (stream.json, made by
// `python -m edge.record_building`). Sensors are simulated; AI answers are real recorded Gemini answers.

// What a page must be told when the story starts at `ms` instead of at the beginning: the newest
// state of every topic, plus the promises, events and photos of the story each room is in now.
function messagesBefore(data, ms) {
  const STATE = ['scenario', 'safety', 'actuators', 'telemetry', 'features', 'gas', 'ai/decision', 'ai/audit'];
  const HISTORY = ['ledger', 'events', 'camera/snapshot', 'ask'];
  const kindOf = (topic) => topic.split('/').slice(2).join('/');
  const past = data.messages.filter((m) => m[0] < ms);
  const latest = new Map();
  for (const m of past) {
    if (m[1].startsWith('vayumitra/building/') ? kindOf(m[1]) === 'active' : STATE.includes(kindOf(m[1]))) latest.set(m[1], m);
  }
  const story = (topic) => (latest.get(`vayumitra/${topic.split('/')[1]}/scenario`) || [0, '', {}])[2].name;
  const actStart = Math.max(0, ...Object.values(data.meta.act_starts_ms).filter((t) => t <= ms));
  const history = past.filter((m) => (m[1] === 'vayumitra/building/events')
    || (m[0] >= actStart && HISTORY.includes(kindOf(m[1])) && !m[1].startsWith('vayumitra/building/')
      && (!m[2].scenario || m[2].scenario === story(m[1]))));
  const first = (m) => (m[1].endsWith('/scenario') ? 0 : 1);        // a new story clears the page, so it goes first
  return [...latest.values(), ...history].sort((a, b) => first(a) - first(b) || a[0] - b[0]);
}
if (typeof module !== 'undefined') module.exports = { messagesBefore };

if (typeof window !== 'undefined') (function () {
  const REPO = 'https://github.com/NEXUS-888/vayumitra';
  const ACT_NAMES = ['Busy morning', 'Gas leak', 'Smog day', 'Pan fire', 'Weak fan', 'Quiet exam'];     // short names for the buttons
  const tour = tourStep();
  const listeners = {};
  const subs = [];
  let data = null;
  let idx = 0;
  let pos = 0;              // playback position, ms of recording
  let speed = 1;
  let last = performance.now();

  const match = (filter, topic) => {
    const f = filter.split('/');
    const t = topic.split('/');
    for (let i = 0; i < f.length; i++) {
      if (f[i] === '#') return true;
      if (f[i] !== '+' && f[i] !== t[i]) return false;
    }
    return f.length === t.length;
  };
  const emit = (ev, ...args) => (listeners[ev] || []).forEach((cb) => cb(...args));
  const deliver = (topic, payload) => {
    if (!subs.some((f) => match(f, topic))) return;
    const text = JSON.stringify(payload);
    emit('message', topic, { toString: () => text });     // what the pages call on an mqtt.js Buffer
  };

  // The pages ask questions by publishing to <room>/ask. Answer with the real answer recorded for it.
  function answer(topic, raw) {
    let q = '';
    try {
      const m = JSON.parse(raw);
      if (typeof m.note === 'string') { toast('Saved in this demo only. Run the full stack to see the AI take your note into account.'); return; }
      q = m.question;
    } catch (e) { return; }
    const room = topic.split('/')[1];
    const isAnswer = (m) => m[1].endsWith('/ai/decision') && m[2].trigger && m[2].trigger.kind === 'question' && m[2].trigger.question === q;
    const found = data.messages.find((m) => isAnswer(m) && m[1].split('/')[1] === room) || data.messages.find(isAnswer);
    if (!found) { toast('This demo only has recorded answers for the suggested questions. Run the full stack to ask anything.'); return; }
    setTimeout(() => deliver(`vayumitra/${room}/ai/decision`, found[2]), 900);
  }

  const client = {
    on(ev, cb) { (listeners[ev] = listeners[ev] || []).push(cb); return client; },
    subscribe(f) { subs.push(...(Array.isArray(f) ? f : [f])); return client; },
    publish(topic, payload) { if (topic.endsWith('/ask')) answer(topic, payload); return client; },
    end() { return client; },
  };
  window.mqtt = { connect: () => client };

  function seek(ms) {
    window.dispatchEvent(new Event('recording-jump'));             // the building log starts again (building-view.js)
    for (const m of messagesBefore(data, ms)) deliver(m[1], m[2]);
    idx = data.messages.findIndex((m) => m[0] >= ms);
    if (idx < 0) idx = 0;
    pos = ms;
  }
  // Another room or page continues at the same moment of the story, not at the beginning
  const remember = () => { try { sessionStorage.setItem('demo-pos', String(Math.round(pos))); } catch (e) { /* private window */ } };
  function startAt() {
    if (tour) return tour.from;
    const asked = new URLSearchParams(location.search).get('t');
    let ms = Number(asked);
    try { if (asked === null) ms = Number(sessionStorage.getItem('demo-pos')); } catch (e) { /* private window */ }
    return ms > 0 && ms < data.meta.duration_ms ? ms : 0;
  }
  // While the tour holds the picture still, repeat the last readings, so no room looks offline
  let repeated = 0;
  function keepAlive(now) {
    if (now - repeated < 20000) return;
    repeated = now;
    for (const m of messagesBefore(data, pos)) if (m[1].endsWith('/telemetry')) deliver(m[1], m[2]);
  }

  function tick() {
    const now = performance.now();
    pos += (now - last) * speed;
    last = now;
    if (tour && pos >= tour.hold) { pos = tour.hold; keepAlive(now); }
    while (idx < data.messages.length && data.messages[idx][0] <= pos) {
      const [, topic, payload] = data.messages[idx++];
      deliver(topic, payload);
    }
    if (idx >= data.messages.length) { idx = 0; pos = 0; }     // loop the story
    if (tour) pointAt(tour.show); else { remember(); updateBar(); }
  }

  // ---------- the demo bar ----------
  let bar;
  function currentAct() {
    let act = 1;
    for (const [n, t] of Object.entries(data.meta.act_starts_ms)) if (pos >= t) act = Math.max(act, Number(n));
    return act;
  }
  function updateBar() {
    if (!bar) return;
    const act = currentAct();
    bar.querySelectorAll('[data-act]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.act) === act)));
  }
  function toast(text) {
    const t = document.createElement('div');
    t.className = 'dp-toast';
    t.textContent = text;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 5000);
  }
  function buildBar() {
    bar = document.createElement('div');
    bar.className = 'dp-bar';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'Recorded demo controls');
    bar.innerHTML = '<span class="dp-note">Recorded demo. Simulated sensors, real Gemini answers. <a href="../">Guided stories</a></span>'
      + `<span class="dp-group">Jump to ${data.meta.acts.map((a, i) => `<button type="button" data-act="${i + 1}" title="${a.replace(/"/g, '&quot;')}">${ACT_NAMES[i] || i + 1}</button>`).join('')}</span>`
      + '<span class="dp-group">Speed <button type="button" data-speed="1" aria-pressed="true">1×</button><button type="button" data-speed="3" aria-pressed="false">3×</button></span>'
      + `<a href="${REPO}#quick-start" target="_blank" rel="noopener">Run it yourself</a>`;
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.act) seek(data.meta.act_starts_ms[b.dataset.act] || 0);
      if (b.dataset.speed) {
        speed = Number(b.dataset.speed);
        bar.querySelectorAll('[data-speed]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      }
      updateBar();
    });
    document.body.appendChild(bar);
    document.body.style.paddingBottom = `${bar.offsetHeight + 16}px`;
  }
  function changeLinks() {
    // No Grafana or Node-RED here: link to screenshots of the real ones instead
    const set = (id, href, text) => { const a = document.getElementById(id); if (a) { a.href = href; a.textContent = text; } };
    set('grafana-link', '../screenshots/grafana.png', 'Grafana (screenshot)');
    set('nodered-link', '../screenshots/nodered.png', 'Node-RED flow (screenshot)');
    const install = document.getElementById('install');
    if (install) install.remove();
  }

  fetch('../stream.json')
    .then((r) => r.json())
    .then((d) => {
      data = d;
      const start = () => {
        changeLinks();
        if (tour) buildTourPanel(tour); else buildBar();
        emit('connect');
        const conn = document.getElementById('conn');
        if (conn) conn.textContent = 'recording';
        seek(startAt());
        last = performance.now();
        setInterval(tick, 100);
      };
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(start, 0));
      else setTimeout(start, 0);
    })
    .catch(() => { document.body.insertAdjacentHTML('afterbegin', '<p style="padding:16px">Could not load the recording (stream.json).</p>'); });
}());
