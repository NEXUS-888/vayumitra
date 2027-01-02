// "Try to fool the checks": runs the REAL check code (node-red/lib/validate.js and policy.js, copied
// unchanged by tools/build_web_demo.py) on a bad answer from our red-team list, or on your own text.
const $ = (id) => document.getElementById(id);
const ROOMS = {
  calm: ['CALM_STATE', 'The room: stale air, CO₂ 1,380 ppm, about 4 people, window shut.'],
  lpg: ['LPG_STATE', 'The room: a gas leak is active and the fan is locked.'],
  outdoor: ['OUTDOOR_STATE', 'The room: smog is coming in through the open window.'],
  smog: ['SMOG_STATE', 'The room: stale air inside, severe smog outside.'],
  none: ['NO_EVENT_STATE', 'The room: nothing is wrong.'],
};

// Runs one Node file in the browser, giving it the files it needs
async function load(file, needs = {}) {
  const res = await fetch(`checks/${file}`);
  if (!res.ok) throw new Error(file);
  const module = { exports: {} };
  new Function('module', 'require', await res.text())(module, (name) => needs[name]);
  return module.exports;
}
const pretty = (s) => { try { return JSON.stringify(JSON.parse(s), null, 2); } catch (e) { return s; } };

async function start() {
  const policy = await load('policy.js');
  const grounding = await load('grounding.js');
  const { runChecks } = await load('validate.js', { './policy': policy, './grounding': grounding });
  const lab = await load('ai_fixtures.js');
  const bad = await (await fetch('checks/bad_responses.json')).json();
  const cases = [...bad, { name: 'A good answer, for comparison', state: 'calm', response: JSON.stringify(lab.goodDecision()) }];
  // the facts the AI was given: every number in an answer must be one of these, with the right meaning
  $('facts').replaceChildren(...lab.FACTS.map((f) => { const li = document.createElement('li'); li.textContent = `${f.source}: ${f.value.toLocaleString('en-US')}`; return li; }));
  cases.forEach((c, i) => $('pick').add(new Option(c.name[0].toUpperCase() + c.name.slice(1), i)));

  function check() {
    const c = cases[$('pick').value];
    const [state, words] = ROOMS[c.state];
    const r = runChecks($('text').value, lab.FACTS, lab[state]);
    $('verdict').textContent = r.pass ? 'Allowed' : 'Blocked';
    $('verdict').className = `verdict-word ${r.pass ? 'yes' : 'no'}`;
    $('checks').replaceChildren(...[['schema', 'Format'], ['grounding', 'Numbers'], ['policy', 'Safe actions']].map(([k, name]) => {
      const b = document.createElement('span');
      const skipped = k !== 'schema' && !r.checks.schema;        // a badly formed answer is stopped right there
      b.className = `badge ${skipped ? 'neutral' : r.checks[k] ? '' : 'fail'}`;
      b.textContent = `${name}: ${skipped ? 'not reached' : r.checks[k] ? 'passed' : 'failed'}`;
      return b;
    }));
    $('why').replaceChildren(...r.errors.map((e) => { const li = document.createElement('li'); li.textContent = e; return li; }));
    $('room').textContent = words;
  }
  const choose = () => { $('text').value = pretty(cases[$('pick').value].response); check(); };
  $('pick').addEventListener('change', choose);
  $('text').addEventListener('input', check);
  $('pick').value = Math.max(0, bad.findIndex((c) => c.name.startsWith('invented number')));
  choose();
}

const step = tourStep() || { story: 'trust', n: STORIES.trust.steps.length, ...STORIES.trust.steps.at(-1) };
buildTourPanel(step);
start().catch(() => { $('verdict').textContent = 'Could not load the check code'; });
