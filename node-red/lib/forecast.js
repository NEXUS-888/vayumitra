// Physics forecast for each ventilation option (the "promise" behind every action).
//
// The AI is NOT allowed to predict numbers. This file does: a CO2 mass balance with the
// closed-form first-order solution
//     C(t) = C_ss + (C_now - C_ss) * e^(-lambda t),   C_ss = C_out + G / lambda
// where G = people x 0.3 L/min x 1000 / V  [ppm/min] and lambda = air changes per minute.
// Inputs come from the edge features: CO2 now, estimated people, window/fan state.
// The AI may quote these numbers; the grounding check makes sure it quotes them exactly.

const ROOM = {
  volumeM3: 30,
  co2OutPpm: 420,
  co2PerPersonLpm: 0.3,           // seated adult (ASHRAE)
  ach: { closed: 0.5, window: 4, fan: 4 },
};
const HORIZON_MIN = 10;

// fanAch: what the fan adds. Rated value until the edge Air Audit has measured the real fan.
function achFor(windowOpen, fanOn, fanAch = ROOM.ach.fan) {
  return (windowOpen ? ROOM.ach.window : ROOM.ach.closed) + (fanOn ? fanAch : 0);
}

function co2After({ co2, people, ach, minutes, co2Out = ROOM.co2OutPpm, volume = ROOM.volumeM3 }) {
  const lambda = ach / 60;                                   // per minute
  const gen = (people * ROOM.co2PerPersonLpm * 1000) / volume; // ppm per minute
  const steady = co2Out + gen / lambda;
  return steady + (co2 - steady) * Math.exp(-lambda * minutes);
}

// How much CO2 one extra person adds after t minutes (used to explain a broken promise).
function ppmPerPerson(ach, minutes, volume = ROOM.volumeM3) {
  const lambda = ach / 60;
  return ((ROOM.co2PerPersonLpm * 1000) / volume / lambda) * (1 - Math.exp(-lambda * minutes));
}

const round10 = (x) => Math.round(x / 10) * 10;

// Forecast CO2 in HORIZON_MIN minutes for every option, from the latest features.
function forecastOptions(f, horizonMin = HORIZON_MIN) {
  const people = Math.max(0, f.occ_co2 || 0);
  const co2 = f.co2_avg1;
  const w = Boolean(f.window_open);
  const fan = Boolean(f.fan_on);
  const fanAch = typeof f.fan_ach === 'number' ? f.fan_ach : ROOM.ach.fan;   // measured fan, if audited
  const at = (windowOpen, fanOn) => round10(co2After({ co2, people, ach: achFor(windowOpen, fanOn, fanAch), minutes: horizonMin }));
  return {
    horizon_min: horizonMin,
    people,
    now_ppm: Math.round(co2),
    options: {
      no_change: at(w, fan),
      fan_on: at(w, true),
      open_window: at(true, fan),
      fan_and_window: at(true, true),
    },
  };
}

module.exports = { ROOM, HORIZON_MIN, achFor, co2After, ppmPerPerson, forecastOptions };
