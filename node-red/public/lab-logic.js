// Test Lab: what the page offers, and how it decides "as expected". No drawing here (that is lab.js).
// Used by the browser and by the tests: tests/js/lab.test.js, tests/python/test_lab_situations.py.

// Plain names for the events the rules can find (node-red/lib/rules.js)
const EVENT_NAMES = {
  lpg_leak: 'Gas leak (LPG)', smoke_fire: 'Smoke or fire', sensor_fault: 'Sensor fault',
  poor_ventilation: 'Stale air', crowding: 'Crowded room', occupancy_mismatch: 'Camera and CO₂ disagree',
  fan_not_helping: 'Fan is not enough', weak_fan: 'Fan needs service', cooking_fumes: 'Cooking fumes',
  outdoor_pollution: 'Dust coming from outside', stale_and_smog: 'Stale air inside, smog outside', heat_discomfort: 'Too hot', muggy_air: 'Muggy air',
  noisy_environment: 'Noisy room',
};

// The stories in scenarios/*.yaml, in the order they are shown
const STORY_TITLES = {
  normal_day: 'Normal day', crowded_meeting: 'Crowded meeting', clogged_fan: 'Clogged fan',
  cooking: 'Cooking', outdoor_pollution: 'Smog outside', heat_humidity_afternoon: 'Hot afternoon',
  monsoon_muggy: 'Muggy monsoon day', noisy_room: 'Loud discussion', sensor_fault: 'CO₂ sensor freezes',
  lpg_leak: 'LPG gas leak', kitchen_smoke: 'Pan fire', smog_meeting: 'Meeting on a smog day', exam_quiet: 'Quiet exam',
};

// Simulated minutes, measured on the running system: when the fan switches on (false = it must stay off)
// and when everything has happened. The page turns these into "in about 20 seconds".
const TIMING = {
  normal_day: { fan: false, done: 40 }, crowded_meeting: { fan: 8, done: 19 }, clogged_fan: { fan: 3, done: 23 },
  cooking: { fan: 7, done: 7 }, outdoor_pollution: { fan: false, done: 10 }, heat_humidity_afternoon: { fan: false, done: 3 },
  monsoon_muggy: { fan: false, done: 3 }, noisy_room: { fan: false, done: 15 }, sensor_fault: { fan: false, done: 9 },
  lpg_leak: { fan: false, done: 8 }, kitchen_smoke: { fan: false, done: 6 },
  smog_meeting: { fan: false, done: 10 }, exam_quiet: { fan: false, done: 9 },
};

// Why the fan stays off while one of these is going on
const FAN_WHY = {
  heat_discomfort: 'a fan does not cool the room, the AC does', muggy_air: 'it would only move damp air around',
  outdoor_pollution: 'it would pull more dust in', stale_and_smog: 'it would pull the smog in', sensor_fault: 'the readings can’t be trusted',
  lpg_leak: 'switching it could make a spark', smoke_fire: 'switching it could make a spark',
};

// Situations that are not in the stories. `order` goes to the room (edge/run_lab.py).
const EXTRAS = [
  { id: 'camera', title: 'Camera and CO₂ disagree', what: 'Eight people breathe in the room, but the camera counts one.', minutes: 9, done: 2,
    order: { fresh: true, set: { people: 8, window: false, talking: 0.3 }, camera_people: 1 },
    expected: { alarm: false, events: ['occupancy_mismatch'], allowed_events: ['crowding', 'poor_ventilation', 'noisy_environment'] } },
  { id: 'glitch', title: 'One wrong CO₂ reading', what: 'CO₂ jumps by 800 ppm for a single reading. Nothing else changes.', minutes: 5, done: 1,
    order: { fresh: true, set: { faults: { co2: 'spike' } } },
    expected: { alarm: false, events: ['sensor_fault'], allowed_events: [], fan: false } },
  { id: 'frozen_rh', title: 'Humidity sensor freezes', what: 'The sensor keeps sending the same number.', minutes: 5, done: 2,
    order: { fresh: true, set: { faults: { rh: 'freeze' } } },
    expected: { alarm: false, events: ['sensor_fault'], allowed_events: [], fan: false } },
  { id: 'very_stale', title: 'CO₂ forced to 2,500 ppm', what: 'A typed value instead of a story.', minutes: 6, done: 4,
    order: { fresh: true, hold: { co2_ppm: 2500 } },
    expected: { alarm: false, events: ['poor_ventilation'], allowed_events: ['crowding'], fan: 3 } },
  { id: 'little_gas', title: 'A little gas, below the alarm', what: '600 ppm LPG. The alarm starts at about 900, so it must stay quiet.', minutes: 5, done: 5,
    order: { fresh: true, hold: { lpg_ppm: 600 } },
    expected: { alarm: false, events: [], allowed_events: [], fan: false } },
];

// Situations for the whole building: `first` goes to the chosen room, `others` to the other test rooms.
const BUILDING = [
  { id: 'b_gas', title: 'Gas leak in one room', what: 'Every room is warned and every fan is held.', event: 'building_gas_alert', done: 8, fan: false,
    result: 'Gas alert for the whole building', first: { play: 'lpg_leak' }, others: { play: 'normal_day' } },
  { id: 'b_smog', title: 'Smog in every room', what: 'The same dust everywhere means it comes from outside.', event: 'shared_outdoor_pollution', done: 11, fan: false,
    result: 'One shared cause: outdoor air', first: { play: 'outdoor_pollution' }, others: { play: 'outdoor_pollution' } },
  { id: 'b_stale', title: 'Stale air in every room', what: 'Points at the building’s fresh-air supply, not at one room.', event: 'shared_poor_ventilation', done: 9, fan: 9,
    result: 'One shared cause: weak ventilation',
    first: { fresh: true, set: { people: 8, window: false, talking: 0.2 } }, others: { fresh: true, set: { people: 8, window: false, talking: 0.2 } } },
  { id: 'b_heat', title: 'Heat in every room', what: 'The building is heating up, not one room.', event: 'shared_heat_discomfort', done: 3, fan: false,
    result: 'One shared cause: building heat', first: { play: 'heat_humidity_afternoon' }, others: { play: 'heat_humidity_afternoon' } },
  { id: 'b_muggy', title: 'Muggy air in every room', what: 'Humid weather, so a fan will not help.', event: 'shared_muggy_air', done: 3, fan: false,
    result: 'One shared cause: humid weather', first: { play: 'monsoon_muggy' }, others: { play: 'monsoon_muggy' } },
];

// "What is happening": the physics model turns these into readings
const SET_FIELDS = [
  { key: 'people', label: 'People', unit: '', step: 1 },
  { key: 'talking', label: 'Share of people talking', unit: '%', step: 0.05, show: (v) => Math.round(v * 100) },
  { key: 'gas_leak_lpm', label: 'LPG leak', unit: 'L/min', step: 0.5 },
  { key: 'heat_load_w', label: 'Sun and appliances', unit: 'W', step: 100 },
  { key: 'outdoor_temp_c', label: 'Outside temperature', unit: '°C', step: 0.5 },
  { key: 'outdoor_rh_pct', label: 'Outside humidity', unit: '%', step: 1 },
  { key: 'outdoor_pm25', label: 'Outside dust (PM2.5)', unit: 'µg/m³', step: 5 },
  { key: 'fan_efficiency', label: 'Real fan strength', unit: '%', step: 0.05, show: (v) => Math.round(v * 100) },
];

// "Force a reading": the room is moved to this value and kept there
const HOLD_FIELDS = [
  { key: 'co2_ppm', label: 'CO₂', unit: 'ppm', step: 50, start: 1800, hint: 'Stale air: 1,000 and rising, or 1,500 and more' },
  { key: 'temp_c', label: 'Temperature', unit: '°C', step: 0.5, start: 35, hint: 'Too hot: feels like 30 °C or more while CO₂ is under 1,000' },
  { key: 'rh_pct', label: 'Humidity', unit: '%', step: 1, start: 90, hint: 'Muggy: very damp air below 28 °C' },
  { key: 'pm25', label: 'Dust (PM2.5)', unit: 'µg/m³', step: 5, start: 180, hint: 'From outside: 60 or more and rising, window open' },
  { key: 'noise_db', label: 'Noise', unit: 'dBA', step: 1, start: 72, hint: 'Noisy: 5-minute average of 55 or more, for 10 minutes' },
  { key: 'lpg_ppm', label: 'LPG gas', unit: 'ppm', step: 50, start: 3000, hint: 'Alarm at about 900. The fan locks at once' },
];

// expected: { alarm, events, allowed_events, fan } · seen: { events: [types], alarm, fan, finished }
// fan: a minute = it must switch on (at about then), false = it must stay off, missing = either is fine
// pass = everything expected was seen and nothing else. "Nothing happens" needs the whole story to pass.
function judge(expected, seen) {
  const rows = [];
  if (expected.alarm) rows.push({ text: 'Gas alarm rings', done: Boolean(seen.alarm) });
  for (const type of expected.events) rows.push({ text: EVENT_NAMES[type] || type, done: seen.events.includes(type) });
  if (typeof expected.fan === 'number') rows.push({ text: 'Fan switches on', at: expected.fan, done: Boolean(seen.fan) });
  const quiet = !rows.length;
  if (quiet) rows.push({ text: 'Nothing: VayuMitra stays quiet', done: Boolean(seen.finished) });

  const surprises = seen.events.filter((t) => !expected.events.includes(t) && !expected.allowed_events.includes(t));
  if (seen.alarm && !expected.alarm) surprises.push('gas alarm');
  if (seen.fan && expected.fan === false) surprises.push('fan switched on');

  let verdict = 'running';
  if (surprises.length) verdict = 'fail';
  else if (rows.every((r) => r.done)) verdict = 'pass';
  else if (seen.finished) verdict = 'fail';
  return { verdict, rows, surprises };
}

// ---- the real board (edge/board_lab.py) ----
const READING_NAMES = { co2_ppm: 'CO₂', pm25: 'dust', temp_c: 'temperature', rh_pct: 'humidity', noise_db: 'noise', window_open: 'window', gas_rs_r0: 'gas' };

// What is real and what is simulated on the real board right now. st = its lab/state message
function boardNotice(st) {
  if (!st || !st.board_online) return 'The board is offline. Check its USB power and that the hotspot is on.';
  if (st.waiting) return 'Waiting for the board: after gas it keeps its alarm and fan lock until the air was clean for 30 seconds.';
  if (st.mode === 'live') return 'Real sensors now. Pick a situation or force a value to simulate it on the real board.';
  const simulated = Object.keys(READING_NAMES).filter((k) => st.simulated.includes(k));
  const real = Object.keys(READING_NAMES).filter((k) => !st.simulated.includes(k));
  const names = (list) => list.map((k) => READING_NAMES[k]).join(', ');
  return real.length ? `Simulated: ${names(simulated)}. Still real: ${names(real)}.`
    : 'Every reading is simulated. The fan, buzzer, lights and gas alarm are the real board.';
}

// Has the situation that was clicked really begun in the room?
const hasBegun = (st, current) => st.mode !== 'live' && !st.waiting && st.t_min < 1 && Boolean(current.event || st.story === current.story);

// Rooms that take part: the real board only if it is the chosen room, never as "one of the others"
const takingPart = (ids, selected, isReal) => ids.filter((id) => id === selected || !isReal(id));

if (typeof module !== 'undefined') {
  module.exports = { EVENT_NAMES, STORY_TITLES, TIMING, FAN_WHY, EXTRAS, BUILDING, SET_FIELDS, HOLD_FIELDS, judge, boardNotice, hasBegun, takingPart };
}
