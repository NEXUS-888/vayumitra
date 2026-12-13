// Node-RED glue for the AI side. Function nodes call these one-liners; all real logic is in
// pipeline.js and friends (unit-tested). This file connects them to MQTT, the camera, the
// Gemini client, the quota file and recorded/.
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

const DATA = path.join(__dirname, '..');            // /data in the container
const QUOTA_FILE = path.join(DATA, 'quota.json');
const SNAP_DIR = path.join(DATA, 'shared', 'snapshots');
const PHOTO_WAIT_MS = 5000;

let quota = null;
let store = null;
const photoWaiters = [];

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

// ---- inputs ----
function onFeatures(f, flow) {
  const rs = stateFor(flow);
  const ledger = ledgerFor(flow);
  const trigger = triggerFor(flow);
  if (rs.onFeatures(f)) {                         // new scenario: forget open promises and counters
    ledger.reset();
    trigger.reset();
    flow.set('aiCounters', {});
  }
  const out = [];
  for (const r of ledger.onFeatures(f, rs.get().nowS)) {
    out.push({ topic: topics.ledger, payload: { ts: tsOf(rs), room: topics.ROOM, scenario: rs.get().scenario,
      event: 'resolved', ...r, summary: ledger.summary() } });
  }
  const batch = trigger.onTick(rs.get().nowS);
  return { publish: out, batch };
}

function onEvent(ev, flow) {
  return triggerFor(flow).onEvent(ev, Date.parse(ev.ts) / 1000);
}

function onQuestion(payload, flow) {
  const q = typeof payload === 'string' ? payload : payload && payload.question;
  if (!q || !String(q).trim()) return null;
  return triggerFor(flow).onQuestion(q, stateFor(flow).get().nowS);
}

function onState(topic, payload, flow) {
  const rs = stateFor(flow);
  if (topic === topics.actuators) rs.onActuators(payload);
  else if (topic === topics.safety) rs.onSafety(payload);
  else if (topic === topics.cameraSnapshot) {
    rs.onSnapshot(payload);
    while (photoWaiters.length) photoWaiters.shift()(payload);
  }
}

function waitForPhoto(ms) {
  return new Promise((resolve) => {
    const done = (m) => { clearTimeout(timer); resolve(m); };
    const timer = setTimeout(() => { const i = photoWaiters.indexOf(done); if (i >= 0) photoWaiters.splice(i, 1); resolve(null); }, ms);
    photoWaiters.push(done);
  });
}

// ---- one AI decision ----
async function handle(batch, { flow, env, send }) {
  const rs = stateFor(flow);
  const ledger = ledgerFor(flow);
  const s = rs.get();
  const modeEnv = String(env.get('AI_MODE') || 'replay').toLowerCase();
  const apiKey = env.get('GEMINI_API_KEY');
  const mode = (modeEnv === 'live' || modeEnv === 'record') && !apiKey ? 'off' : modeEnv;
  const counters = flow.get('aiCounters') || {};
  flow.set('aiCounters', counters);

  const askPhoto = () => send({ topic: topics.cameraRequest, payload: { ts: tsOf(rs), room: topics.ROOM, reason: batch.kind } });
  const requestPhoto = async () => {
    askPhoto();
    const snap = await waitForPhoto(PHOTO_WAIT_MS);
    if (!snap) return null;
    try { return { base64: fs.readFileSync(path.join(SNAP_DIR, path.basename(snap.file))).toString('base64'), meta: snap }; } catch (e) { return null; }
  };
  if (mode !== 'live' && mode !== 'record' && needsPhoto(batch)) askPhoto();   // UI still shows a blurred photo

  const out = await decide(batch, {
    mode, scenario: s.scenario, nowS: s.nowS, features: s.features || {},
    events: engineFor(flow).active(), room: rs.room(), ledger,
    quota: getQuota(env), store: getStore(), counters, camera: s.camera,
    requestPhoto,
    gemini: (model, body) => callGemini({ apiKey, model, body }),
  });

  const ts = tsOf(rs);
  const common = { ts, room: topics.ROOM, scenario: s.scenario, key: out.key };
  send({ topic: topics.aiDecision, retain: true, payload: { ...common, trigger: batch, source: out.source, model: out.model,
    decision: out.decision, grounding: out.grounding, checks: out.checks, forecast: out.forecast,
    promise: out.promise, latency_ms: out.audit.latency_ms, gemini_latency_ms: out.audit.gemini_latency_ms,
    photo: s.camera ? s.camera.file : null } });
  if (out.fanCmd) { send({ topic: topics.cmdFan, payload: out.fanCmd }); rs.noteFanCmd(); }
  if (out.promise) send({ topic: topics.ledger, payload: { ...common, event: 'made', ...out.promise, summary: ledger.summary() } });
  send({ topic: topics.aiAudit, payload: { ...common, ...out.audit } });
}

module.exports = { onFeatures, onEvent, onQuestion, onState, handle };
