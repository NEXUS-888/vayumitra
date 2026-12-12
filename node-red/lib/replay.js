// recorded/<scenario>.json: every real prompt sent to Gemini and every real answer.
//   record mode: call Gemini and save here (a key already saved is reused: resumable, saves quota)
//   replay mode: answer with the saved real response for the same moment of the scenario
// These files are written ONLY by real Gemini calls. Never edit them by hand.
const fs = require('fs');
const path = require('path');

function createStore(dir) {
  const file = (scenario) => path.join(dir, `${String(scenario).replace(/[^a-z0-9_-]/gi, '_')}.json`);
  const cache = {};

  function load(scenario) {
    if (cache[scenario]) return cache[scenario];
    try {
      cache[scenario] = JSON.parse(fs.readFileSync(file(scenario), 'utf8'));
    } catch (err) {
      cache[scenario] = { scenario, note: 'Real Gemini prompts and responses recorded by VayuMitra (AI_MODE=record).', calls: [] };
    }
    return cache[scenario];
  }

  function find(scenario, key) {
    return load(scenario).calls.find((c) => c.key === key) || null;
  }

  function save(scenario, record) {
    const data = load(scenario);
    data.calls = data.calls.filter((c) => c.key !== record.key).concat([record]);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file(scenario), `${JSON.stringify(data, null, 2)}\n`);
  }

  return { find, save, load };
}

module.exports = { createStore };
