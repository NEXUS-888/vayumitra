// Node-RED glue for the AI side. Function nodes call these one-liners; all real logic is in
// pipeline.js and friends (unit-tested). This file connects them to MQTT, the camera, the
// Gemini client, the quota file and recorded/. Every room has its own state (rooms.js); the
// quota is shared, because Google counts requests per project, not per room.
const fs = require('fs');
const path = require('path');
const topics = require('./topics');
const { decide, needsPhoto } = require('./pipeline');
const { createQuota, modelsFromEnv } = require('./quota');
const { callGemini } = require('./gemini');
const { createStore } = require('./replay');
const { stateFor } = require('./roomstate');
const { engineFor } = require('./correlate');
const { ledgerFor } = require('./ledger');
const { triggerFor } = require('./trigger');
const { renewFan } = require('./fantimer');
const { THRESHOLDS } = require('./rules');
const { buildingFor } = require('./building');
const { per, slot } = require('./rooms');
const { createAiSwitch } = require('./aiswitch');

const DATA = path.join(__dirname, '..');            // /data in the container
const QUOTA_FILE = path.join(DATA, 'quota.json');
const SNAP_DIR = path.join(DATA, 'shared', 'snapshots');
const PHOTO_WAIT_MS = 5000;

const aiSwitch = createAiSwitch();
let quota = null;
let store = null;
const photoWaiters = new Map();   // room -> callbacks waiting for that room's next photo

function getQuota(env) {
  if (!quota) {
    quota = createQuota({
      models: modelsFromEnv((k) => env.get(k)),
      store: {
        load: () => { try { return JSON.parse(fs.readFileSync(QUOTA_FILE, 'utf8')); } catch (e) { return null; } },
        save: (o) => { try { fs.writeFileSync(QUOTA_FILE, JSON.stringify(o, null, 1)); } catch (e) { /* read-only: keep in memory */ } },
      },
    });
  }
  return quota;
}
const getStore = () => store || (store = createStore(path.join(DATA, 'recorded')));
const tsOf = (rs) => new Date(rs.get().nowS * 1000).toISOString();

// ---- inputs (room = the room id from the MQTT topic, e.g. 'kitchen') ----
function onFeatures(f, flow, room) {
  if (!topics.isRoomId(room)) return { publish: [], batch: null };
  const rs = stateFor(flow, room);
  const ledger = ledgerFor(flow, room);
  const trigger = triggerFor(flow, room);
  if (rs.onFeatures(f)) {                         // new scenario: forget open promises and counters
    ledger.reset();
    trigger.reset();
    slot(flow, room).aiCounters = {};
  }
  const out = [];
  for (const r of ledger.onFeatures(f, rs.get().nowS)) {
    out.push({ topic: topics.forRoom(room).ledger, payload: { ts: tsOf(rs), room, scenario: rs.get().scenario,
      event: 'resolved', ...r, summary: ledger.summary() } });
  }
  // The note asks for no fan: let its timer run out, unless the air is so bad that breathing comes first
  const quiet = rs.get().noteAvoid.includes('fan_on') && !(f.co2_avg1 >= THRESHOLDS.co2BreatheFirst);
  const again = quiet ? null : renewFan(rs.room(), engineFor(flow, room).active(), rs.get().nowS, buildingFor(flow).fanHold());
  if (again) { rs.noteRenewal(again); out.push({ topic: topics.forRoom(room).cmdFan, payload: again }); }
  const batch = trigger.onTick(rs.get().nowS);
  return { publish: out, batch };
}

function onEvent(ev, flow) {
  if (!ev || !topics.isRoomId(ev.room)) return null;
  return triggerFor(flow, ev.room).onEvent(ev, Date.parse(ev.ts) / 1000);
}

// A question ({question}) or a note about the room ({note}) from the page
function onQuestion(payload, flow, room) {
  if (payload && typeof payload.note === 'string') {
    if (!topics.isRoomId(room)) return null;
    const rs = stateFor(flow, room);
    const active = engineFor(flow, room).active();
    // A new wish matters now only if something is wrong. During a gas alarm it never does.
    if (!rs.onNote(payload.note) || !active.length || active.some((e) => e.severity === 'critical')) return null;
    return triggerFor(flow, room).onNote(rs.get().note, rs.get().nowS);
  }
  const q = typeof payload === 'string' ? payload : payload && payload.question;
  if (!q || !String(q).trim() || !topics.isRoomId(room)) return null;
  return triggerFor(flow, room).onQuestion(q, stateFor(flow, room).get().nowS);
}

function onState(topic, payload, flow) {
  const room = topics.roomOf(topic);
  if (!topics.isRoomId(room)) return;
  const kind = topics.kindOf(topic);
  const rs = stateFor(flow, room);
  if (kind === 'actuators') rs.onActuators(payload);
  else if (kind === 'safety') rs.onSafety(payload);
  else if (kind === 'camera/snapshot') {
    rs.onSnapshot(payload);
    const waiting = photoWaiters.get(room) || [];
    photoWaiters.delete(room);
    for (const done of waiting) done(payload);
  }
}

function waitForPhoto(room, ms) {
  return new Promise((resolve) => {
    const list = photoWaiters.get(room) || [];
    photoWaiters.set(room, list);
    const done = (m) => { clearTimeout(timer); resolve(m); };
    const timer = setTimeout(() => { const i = list.indexOf(done); if (i >= 0) list.splice(i, 1); resolve(null); }, ms);
    list.push(done);
  });
}

// Which AI mode this room uses. AI_LIVE_ROOMS=room1 lets only the real ESP32 room call Gemini; the
// simulated rooms next to it replay recordings, so they never eat the small free daily quota.
// The same holds for that room while the Test Lab plays it faster than real time (labSpeed).
const LAB_LIVE_SPEED = 5;
function modeFor(room, env, labSpeed = 0, wanted = null) {          // wanted: from the switch on the pages
  const mode = wanted || String(env.get('AI_MODE') || 'replay').toLowerCase();
  if (mode !== 'live' && mode !== 'record') return mode;
  const only = String(env.get('AI_LIVE_ROOMS') || '').split(',').map((r) => r.trim()).filter(Boolean);
  if ((only.length && !only.includes(room)) || labSpeed > LAB_LIVE_SPEED) return 'replay';
  return env.get('GEMINI_API_KEY') ? mode : 'off';
}

// The AI switch: a click on a page, or every 10 s so new pages and a new day's quota are up to date
function onSwitch(msg, env) {
  if (msg.topic === topics.building.aiSwitchSet && !msg.retain) aiSwitch.set(msg.payload, env);
  return [{ topic: topics.building.aiSwitchState, retain: true, payload: aiSwitch.status(env, getQuota(env)) }];
}

// ---- one AI decision ----
async function handle(batch, { flow, env, send }) {
  const room = batch.room || topics.DEFAULT_ROOM;
  const T = topics.forRoom(room);
  const rs = stateFor(flow, room);
  const ledger = ledgerFor(flow, room);
  const building = buildingFor(flow);
  const s = rs.get();
  const apiKey = env.get('GEMINI_API_KEY');
  const mode = modeFor(room, env, (s.features || {}).lab_speed, aiSwitch.mode(env));
  const counters = per(flow, room, 'aiCounters', () => ({}));

  const askPhoto = () => send({ topic: T.cameraRequest, payload: { ts: tsOf(rs), room, reason: batch.kind } });
  const requestPhoto = async () => {
    askPhoto();
    const snap = await waitForPhoto(room, PHOTO_WAIT_MS);
    if (!snap) return null;
    try { return { base64: fs.readFileSync(path.join(SNAP_DIR, path.basename(snap.file))).toString('base64'), meta: snap }; } catch (e) { return null; }
  };
  if (mode !== 'live' && mode !== 'record' && needsPhoto(batch)) askPhoto();   // UI still shows a blurred photo

  const noteThen = s.note;                      // the note this answer is about; it may change while Gemini thinks
  const out = await decide(batch, {
    mode, scenario: s.scenario, nowS: s.nowS, features: s.features || {},
    events: engineFor(flow, room).active(), ledger,
    // other rooms matter too: a gas alarm anywhere holds every fan; shared causes explain local ones
    room: { ...rs.room(), buildingHold: building.fanHold(),
      buildingEvents: building.active().filter((b) => !(b.rooms.length === 1 && b.rooms[0] === room)) },
    quota: getQuota(env), store: getStore(), counters, camera: s.camera, note: s.note, noteAvoid: s.noteAvoid,
    requestPhoto,
    // the room as it is after the Gemini call (a gas alarm may have started meanwhile)
    stateNow: () => {
      const active = engineFor(flow, room).active();
      const r = stateFor(flow, room).room();
      return { fanLocked: r.fanLocked, fanOn: r.fanOn, hazardActive: active.some((e) => e.severity === 'critical'),
        buildingHold: building.fanHold(), activeEvents: active, lastFanCmdS: r.lastFanCmdS, nowS: rs.get().nowS };
    },
    gemini: (model, body) => callGemini({ apiKey, model, body }),
  });

  if (out.source !== 'fallback' && out.decision.note_avoid) rs.setNoteAvoid(noteThen, out.decision.note_avoid);
  const ts = tsOf(rs);
  const common = { ts, room, scenario: s.scenario, key: out.key };
  send({ topic: T.aiDecision, retain: true, payload: { ...common, trigger: batch, source: out.source, model: out.model,
    decision: out.decision, grounding: out.grounding, checks: out.checks, forecast: out.forecast,
    note: s.note, note_avoid: s.noteAvoid, promise: out.promise, latency_ms: out.audit.latency_ms, gemini_latency_ms: out.audit.gemini_latency_ms,
    photo: s.camera ? s.camera.file : null } });
  if (out.fanCmd) { send({ topic: T.cmdFan, payload: out.fanCmd }); rs.noteFanCmd(out.fanCmd); }
  if (out.promise) send({ topic: T.ledger, payload: { ...common, event: 'made', ...out.promise, summary: ledger.summary() } });
  send({ topic: T.aiAudit, payload: { ...common, ...out.audit } });
}

module.exports = { onFeatures, onEvent, onQuestion, onState, onSwitch, handle, modeFor };
