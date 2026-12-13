// VayuMitra web demo player. It stands in for mqtt.js: the Copilot pages are UNCHANGED, but instead
// of a live broker they receive a recording of the real stack's MQTT traffic (stream.json, made by
// `python -m edge.record_building`). Sensors are simulated; AI answers are real recorded Gemini answers.
(function () {
  const REPO = 'https://github.com/NEXUS-888/vayumitra';
  const STATE_KINDS = ['scenario', 'safety', 'actuators', 'telemetry', 'features', 'gas', 'ai/decision', 'ai/audit', 'active'];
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
    try { q = JSON.parse(raw).question; } catch (e) { return; }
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

  // Jump: send the latest state of every topic before that moment, then play on from there.
  function seek(ms) {
    const latest = new Map();
    let i = 0;
    for (; i < data.messages.length && data.messages[i][0] < ms; i++) {
      const [, topic] = data.messages[i];
      const kind = topic.split('/').slice(2).join('/');
      if (STATE_KINDS.includes(kind) || topic.startsWith('vayumitra/building/active')) latest.set(topic, data.messages[i]);
    }
    for (const m of [...latest.values()].sort((a, b) => a[0] - b[0])) deliver(m[1], m[2]);
    idx = i;
    pos = ms;
  }

  function tick() {
    const now = performance.now();
    pos += (now - last) * speed;
    last = now;
    while (idx < data.messages.length && data.messages[idx][0] <= pos) {
      const [, topic, payload] = data.messages[idx++];
      deliver(topic, payload);
    }
    if (idx >= data.messages.length) { idx = 0; pos = 0; }     // loop the story
    updateBar();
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
    bar.querySelector('.dp-act').textContent = `Act ${act} of ${data.meta.acts.length}: ${data.meta.acts[act - 1]}`;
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
    const css = document.createElement('style');
    css.textContent = `
      body { padding-bottom: 92px; }
      .dp-bar { position: fixed; left: 0; right: 0; bottom: 0; z-index: 20; background: var(--ink); color: var(--paper);
        display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; padding: 10px 20px; font-size: .88rem; }
      .dp-bar b { color: #8fd3c8; }
      .dp-bar .dp-act { flex: 1 1 260px; font-weight: 600; }
      .dp-bar button { font: inherit; font-size: .8rem; border: 1px solid rgb(255 255 255 / .35); background: transparent; color: inherit;
        border-radius: 999px; padding: 3px 11px; cursor: pointer; }
      .dp-bar button[aria-pressed="true"] { background: var(--paper); color: var(--ink); }
      .dp-bar a { color: #8fd3c8; }
      .dp-group { display: flex; gap: 4px; align-items: center; flex-wrap: wrap; }
      .dp-toast { position: fixed; left: 50%; bottom: 104px; transform: translateX(-50%); z-index: 21; background: var(--ink); color: var(--paper);
        padding: 10px 16px; border-radius: 10px; max-width: min(520px, 92vw); font-size: .9rem; }
      @media (max-width: 720px) { body { padding-bottom: 150px; } .dp-bar { padding: 10px 16px; } }`;
    document.head.appendChild(css);
    bar = document.createElement('div');
    bar.className = 'dp-bar';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'Recorded demo controls');
    bar.innerHTML = `<span><b>Recorded demo</b> of the real stack · simulated sensors · real Gemini answers</span>`
      + '<span class="dp-act"></span>'
      + `<span class="dp-group">Jump to ${data.meta.acts.map((a, i) => `<button type="button" data-act="${i + 1}" title="${a.replace(/"/g, '&quot;')}">${i + 1}</button>`).join('')}</span>`
      + '<span class="dp-group">Speed <button type="button" data-speed="1" aria-pressed="true">1×</button><button type="button" data-speed="3">3×</button></span>'
      + `<a href="${REPO}#quick-start" target="_blank" rel="noopener">Run it yourself ↗</a>`;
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
    // No Grafana or Node-RED here: link to screenshots of the real ones instead
    const set = (id, href, text) => { const a = document.getElementById(id); if (a) { a.href = href; a.textContent = text; } };
    set('grafana-link', '../screenshots/grafana.png', 'Grafana (screenshot) ↗');
    set('nodered-link', '../screenshots/nodered.png', 'Node-RED flow (screenshot) ↗');
    const install = document.getElementById('install');
    if (install) install.remove();
  }

  fetch('../stream.json')
    .then((r) => r.json())
    .then((d) => {
      data = d;
      const start = () => {
        buildBar();
        emit('connect');
        const conn = document.getElementById('conn');
        if (conn) conn.textContent = 'recording';
        last = performance.now();
        setInterval(tick, 100);
      };
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(start, 0));
      else setTimeout(start, 0);
    })
    .catch(() => { document.body.insertAdjacentHTML('afterbegin', '<p style="padding:16px">Could not load the recording (stream.json).</p>'); });
}());
