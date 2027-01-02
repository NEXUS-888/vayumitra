// The guided tour of the web demo: four short stories for someone with 3 minutes.
// Each step opens one real page, plays a few seconds of the recording, stops, and points at one
// thing. tests/js/tour.test.js replays the recording to check that the words are true.
//
//   from, hold: ms in web-demo/stream.json (play from .. then stop at hold)
//   show:       CSS selector of the part to point at
const TOUR_REPO = 'https://github.com/NEXUS-888/vayumitra';
const STORIES = {
  gas: {
    name: 'A gas leak',
    steps: [
      { page: 'index.html', from: 155500, hold: 160000, show: '#alerts', title: 'Gas starts leaking in the kitchen',
        text: 'The alarm comes from a fixed rule on the kitchen’s own device. It needs no AI and no network.' },
      { page: 'room.html?room=room2', from: 164000, hold: 164000, show: '#fan', title: 'The kitchen fan is locked',
        text: 'Switching a fan can make a spark, so it stays exactly as it was. The AI cannot unlock it.' },
      { page: 'room.html?room=room1', from: 164000, hold: 164000, show: '#bldg', title: 'The other rooms are warned too',
        text: 'This is the classroom. Its own air is fine, but it is told where the leak is, and its fan is held as well.' },
    ],
  },
  trust: {
    name: 'Can you trust the AI?',
    steps: [
      { page: 'room.html?room=room1', from: 24000, hold: 26500, show: '#explanation', title: 'Every number has a source',
        text: 'This is a real Gemini answer, saved and replayed. Point at an underlined number, or tap it, to see where it came from.' },
      { page: 'room.html?room=room1', from: 26500, hold: 26500, show: '#badges', title: 'Three checks run before you see an answer',
        text: 'Is the format right? Is every number real? Is the action safe? If Gemini fails twice, fixed rules answer instead.' },
      { page: 'fool.html', show: '#fool', title: 'Now try to fool it',
        text: 'Pick a bad answer or write your own. The same check code that runs in the real system runs here in your browser.' },
    ],
  },
  listen: {
    name: 'It listens to you',
    steps: [
      { page: 'room.html?room=room1', from: 586500, hold: 589500, show: '#note-form', title: 'Somebody types: exam, keep it quiet',
        text: 'No sensor can measure an exam. When the air gets stale, our fixed rule alone would switch on the loud fan.' },
      { page: 'room.html?room=room1', from: 593000, hold: 596000, show: '.actions', title: 'So it asks for the window, not the fan',
        text: 'Gemini read the note and ruled out the fan. From then on, fixed code holds every answer to that. This is what we use AI for.' },
    ],
  },
  mistake: {
    name: 'It caught its own mistake',
    steps: [
      { page: 'room.html?room=room1', from: 473000, hold: 476000, show: '.promise.open', title: 'The fan goes on, with a promise',
        text: 'VayuMitra forecasts the CO₂ level in 10 minutes and writes it down. What it doesn’t know: we secretly made this fan weak.' },
      { page: 'room.html?room=room1', from: 503000, hold: 508500, show: '.promise.broken', title: 'Ten minutes later, the promise is broken',
        text: 'The air is much worse than forecast. It doesn’t hide that: it shows both numbers and says what could be wrong.' },
      { page: 'room.html?room=room1', from: 536000, hold: 538500, show: '#audit', title: 'Then it finds out why',
        text: 'The room empties, and it times how fast the stale air clears. It measures a fan at 33% strength. We had secretly set it to 35%.' },
    ],
  },
};
const stepUrl = (story, n) => {
  const page = STORIES[story].steps[n - 1].page;
  return `${page}${page.includes('?') ? '&' : '?'}tour=${story}&step=${n}`;
};

// Which step does this page address ask for? null = no tour
function tourStep() {
  const q = new URLSearchParams(location.search);
  const story = Object.hasOwn(STORIES, q.get('tour') || '') ? q.get('tour') : null;
  if (!story) return null;
  const n = Math.min(Math.max(1, Number(q.get('step')) || 1), STORIES[story].steps.length);
  return { story, n, ...STORIES[story].steps[n - 1] };
}

function buildTourPanel(s) {
  const { name, steps } = STORIES[s.story];
  const names = Object.keys(STORIES);
  const next = names[names.indexOf(s.story) + 1];
  const last = s.n === steps.length;
  const forward = !last ? `<a class="tp-main" href="${stepUrl(s.story, s.n + 1)}">Next</a>`
    : next ? `<a class="tp-main" href="${stepUrl(next, 1)}">Next story: ${STORIES[next].name}</a>`
      : `<a class="tp-main" href="${TOUR_REPO}/blob/main/PROOF.md">See the proof for every claim</a>`;
  const free = s.page === 'fool.html' ? 'index.html' : `${s.page}${s.page.includes('?') ? '&' : '?'}t=${s.hold}`;
  const panel = document.createElement('section');
  panel.className = 'tp';
  panel.setAttribute('aria-label', 'Guided tour');
  panel.innerHTML = `<div class="tp-text"><p class="tp-where">${name}, step ${s.n} of ${steps.length}</p>`
    + `<h2>${s.title}</h2><p>${s.text}</p></div>`
    + `<div class="tp-nav">${s.n > 1 ? `<a href="${stepUrl(s.story, s.n - 1)}">Back</a>` : '<a href="../">All stories</a>'}${forward}</div>`
    + `<p class="tp-foot">Recorded demo of the real system. Simulated sensors, real Gemini answers. <a href="${free}">Leave the tour and explore</a></p>`;
  document.body.appendChild(panel);
  document.body.classList.add('touring');
  document.body.style.paddingBottom = `${panel.offsetHeight + 24}px`;
}

// Pages redraw their parts all the time, so the highlight is put back whenever it is lost
let shown = false;
function pointAt(selector) {
  const el = document.querySelector(selector);
  if (!el || !el.offsetHeight) return;
  if (!el.classList.contains('tp-here')) el.classList.add('tp-here');
  if (!shown) { shown = true; el.scrollIntoView({ block: 'center' }); }
}

if (typeof module !== 'undefined') module.exports = { STORIES, stepUrl };
