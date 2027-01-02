// What Node-RED knows about the room besides events: latest features, a one-hour buffer for
// min/avg/max, fan and lock state, last camera snapshot, last fan command time.
// Times are simulation seconds (from each message's ts). Resets when the scenario changes.
const { per } = require('./rooms');
const { DEFAULT_ROOM } = require('./topics');

const NOTE_MAX = 200;

function createRoomState() {
  let s = fresh();

  function fresh() {
    return { scenario: null, features: null, nowS: 0, buffer: [], fanOn: false, fanLocked: false,
      alarm: false, camera: null, lastFanCmdS: null, fanOrder: null, note: null, noteAvoid: [] };
  }

  // Returns true when a new scenario started (callers reset their own state too).
  function onFeatures(f) {
    if (!f || typeof f !== 'object') return false;
    const t = Date.parse(f.ts) / 1000;
    if (!Number.isFinite(t)) return false;
    // A new story: another scenario, or the same one played again (new run_id)
    const changed = (s.scenario !== null && f.scenario && f.scenario !== s.scenario)
      || Boolean(s.run && f.run_id && f.run_id !== s.run);
    if (changed) s = fresh();
    s.scenario = f.scenario || s.scenario;
    s.run = f.run_id || s.run;
    s.features = f;
    s.nowS = t;
    s.fanOn = Boolean(f.fan_on);
    s.buffer.push({ t, co2: f.co2_avg1, temp: f.temp_avg1, pm25: f.pm25_avg1 });
    s.buffer = s.buffer.filter((x) => t - x.t <= 3600);
    return changed;
  }

  function onActuators(a) { if (a) { s.fanOn = Boolean(a.fan_on); s.fanLocked = Boolean(a.fan_locked); } }
  function onSafety(m) { if (m && typeof m.alarm === 'boolean') { s.alarm = m.alarm; s.fanLocked = Boolean(m.fan_locked); } }
  function onSnapshot(m) { if (m && m.file) s.camera = m; }
  function noteFanCmd(cmd) { s.lastFanCmdS = s.nowS; noteRenewal(cmd); }
  // What people in the room typed ("exam going on, keep it quiet"). True if it changed.
  function onNote(text) {
    const note = String(text || '').replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, NOTE_MAX) || null;
    const changed = note !== s.note;
    s.note = note;
    if (changed) s.noteAvoid = [];
    return changed;
  }
  // The actions this note rules out, as read by the AI. Kept for later answers, also without AI.
  function setNoteAvoid(note, actions) { if (note && note === s.note) s.noteAvoid = [...actions]; }
  // The running fan order and when its timer ends (fantimer.js)
  function noteRenewal(cmd) { s.fanOrder = cmd && cmd.on ? { ...cmd, untilS: s.nowS + cmd.duration_min * 60 } : null; }

  function stats(key, d) {
    const vals = s.buffer.map((x) => x[key]).filter((v) => typeof v === 'number');
    if (!vals.length) return null;
    const round = (x) => Number(x.toFixed(d));
    return { min: round(Math.min(...vals)), avg: round(vals.reduce((a, b) => a + b, 0) / vals.length), max: round(Math.max(...vals)) };
  }

  function room() {
    return {
      fanOn: s.fanOn, fanLocked: s.fanLocked, lastFanCmdS: s.lastFanCmdS, fanOrder: s.fanOrder,
      lastHour: { co2_ppm: stats('co2', 0), temp_c: stats('temp', 1), pm25_ugm3: stats('pm25', 0) },
    };
  }

  return { onFeatures, onActuators, onSafety, onSnapshot, onNote, setNoteAvoid, noteFanCmd, noteRenewal, room, get: () => s };
}

function stateFor(flow, room = DEFAULT_ROOM) {
  return per(flow, room, 'roomState', createRoomState);
}

module.exports = { createRoomState, stateFor };
