// Test helpers: build feature messages and feed them to the correlation engine every 5 s.
const { createEngine } = require('../../node-red/lib/correlate');

// A calm, healthy room. Tests override only the fields they care about.
function calm(overrides = {}) {
  return {
    room: 'room1', scenario: 'test',
    co2_avg1: 600, co2_avg5: 600, co2_slope: 0,
    temp_avg1: 25, temp_slope: 0,
    rh_avg1: 50, rh_slope: 0,
    pm25_avg1: 20, pm25_avg5: 20, pm25_slope: 0, pm10_avg1: 28,
    gas_rs_r0: 9.8, gas_avg1: 9.8, gas_slope: 0,
    heat_index_c: 25, dew_point_c: 14,
    occ_co2: 2, occ_settling: false, occ_voice: 'likely_present',
    noise_avg5: 45, window_open: false, fan_on: false, ach: 0.5,
    co2_z: 0, temp_z: 0, rh_z: 0, pm25_z: 0, noise_z: 0,
    fault_flatline: [], fault_jump: [],
    ...overrides,
  };
}

// A simulated stream: keeps its own clock (sim time) and collects every event message.
function stream(engine = createEngine()) {
  let t = Date.parse('2026-12-12T10:00:00Z');
  const events = [];
  const take = (msgs) => { events.push(...msgs.map((m) => m.payload)); return msgs; };
  return {
    engine,
    events,
    // Send the same features every 5 s for `seconds` seconds.
    feed(overrides = {}, seconds = 5) {
      const out = [];
      for (let s = 0; s < seconds; s += 5) {
        t += 5000;
        out.push(...take(engine.onFeatures(calm({ ts: new Date(t).toISOString(), ...overrides }))));
      }
      return out.map((m) => m.payload);
    },
    safety(payload) {
      return take(engine.onSafety({ ts: new Date(t).toISOString(), room: 'room1', ...payload })).map((m) => m.payload);
    },
    camera(payload) {
      return take(engine.onCamera({ ts: new Date(t).toISOString(), room: 'room1', ...payload })).map((m) => m.payload);
    },
    started: () => events.filter((e) => e.state === 'started').map((e) => e.type),
    ended: () => events.filter((e) => e.state === 'ended').map((e) => e.type),
    active: () => engine.active().map((e) => e.type),
  };
}

module.exports = { calm, stream };
