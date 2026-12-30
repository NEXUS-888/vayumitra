// The AI switch in the header of every page: live Gemini or recorded answers. The page only asks;
// Node-RED decides (node-red/lib/aiswitch.js) and tells every open page. In the web demo nobody
// answers, so the switch stays hidden there.
const AI_SWITCH = { state: 'vayumitra/building/aiswitch/state', set: 'vayumitra/building/aiswitch/set' };

// st = the state from Node-RED · roomId = the room this page shows (null = the whole building)
function switchText(st, roomId, nameOf) {
  if (!st.can_switch) return 'AI: recorded answers (no Gemini key in .env)';
  if (!st.live) return 'AI: recorded answers';
  if (!st.calls_left) return 'AI: no live calls left today, the rules answer';
  const where = st.rooms.map(nameOf).join(', ');
  if (roomId && st.rooms.length && !st.rooms.includes(roomId)) return `AI: recorded answers here, live in ${where}`;
  return `AI: live Gemini${!roomId && where ? ` in ${where}` : ''} · ${st.calls_left} calls left today`;
}

function createAiSwitch(client, roomId, nameOf) {
  const el = document.getElementById('ai-switch');
  let st = null;
  let waiting = null;
  function draw() {
    if (!st) return;
    clearTimeout(waiting);
    el.hidden = false;
    for (const id of ['mode', 'budget']) { const old = document.getElementById(id); if (old) old.hidden = true; }   // the switch says it all
    el.disabled = !st.can_switch;
    el.setAttribute('aria-checked', String(st.live));
    el.lastElementChild.textContent = switchText(st, roomId, nameOf);
    const time = st.until && new Date(st.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    el.title = st.live ? `Click for recorded answers.${time ? ` Live ends by itself at ${time}.` : ''}`
      : 'Click for live Gemini. It uses the small free daily quota.';
  }
  el.addEventListener('click', () => {
    client.publish(AI_SWITCH.set, JSON.stringify({ live: !st.live }));
    el.lastElementChild.textContent = 'AI: switching…';
    clearTimeout(waiting);
    waiting = setTimeout(() => { el.lastElementChild.textContent = 'AI: no answer from Node-RED'; }, 4000);
  });
  return { draw, show: (m) => { st = m; draw(); } };
}

if (typeof module !== 'undefined') module.exports = { switchText };
