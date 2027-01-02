// Correlation engine: runs the rule table (rules.js) on every feature message and emits
// event lifecycle messages: started / updated / ended (BUILD_PLAN 4.5).
//
// Times are SIMULATION time (from each message's `ts`), so a sped-up demo behaves exactly
// like real time. One engine per room; in Node-RED it lives in that room's slot (engineFor).
const { RULES, adviceNow } = require('./rules');
const topics = require('./topics');
const { per } = require('./rooms');

const FAULT_MEMORY_S = 120;      // a sensor counts as faulty for 2 min after its last fault
const DEFAULT_PERSIST_S = 120;

function confidenceLevel(score) {
  if (score >= 0.8) return 'high';
  if (score >= 0.5) return 'medium';
  return 'low';
}

function createEngine(room = topics.DEFAULT_ROOM) {
  const T = topics.forRoom(room);
  let st = fresh();

  function fresh() {
    return {
      scenario: null,
      last: null,            // latest features
      nowS: 0,
      alarm: false,          // edge gas alarm state
      alarmInfo: null,       // latest safety message
      faultAt: {},           // sensor -> sim time of its latest fault
      fanOnSinceS: null,
      camera: null,          // { people, atS }
      rules: {},             // rule id -> { active, pendingSinceS, event }
    };
  }

  // Everything the rules can ask besides the feature values.
  function context() {
    const faulty = Object.keys(st.faultAt).filter((s) => st.nowS - st.faultAt[s] <= FAULT_MEMORY_S);
    return {
      alarm: st.alarm,
      faulty,
      healthy: (sensor) => !faulty.includes(sensor),
      isActive: (id) => Boolean(st.rules[id] && st.rules[id].active),
      fanOnForS: st.fanOnSinceS === null ? 0 : st.nowS - st.fanOnSinceS,
      camera: st.camera ? { people: st.camera.people, ageS: st.nowS - st.camera.atS } : null,
    };
  }

  function hazardActive() {
    return RULES.some((r) => r.hazard && st.rules[r.id] && st.rules[r.id].active);
  }

  function evidenceFor(rule, f, ctx) {
    const ev = {};
    for (const key of rule.evidence) ev[key] = f[key];
    // Extra facts that don't come from the feature message
    if (st.alarmInfo && rule.hazard) {
      ev.alarm_latency_ms = st.alarmInfo.latency_ms;
      ev.alarm_gas_rs_r0 = st.alarmInfo.gas_rs_r0;
      ev.fan_locked = st.alarmInfo.fan_locked;
    }
    if (rule.id === 'fan_not_helping') ev.fan_on_min = Math.round(ctx.fanOnForS / 60);
    if (rule.id === 'sensor_fault') ev.faulty_sensors = ctx.faulty;
    if (ctx.camera && ['crowding', 'occupancy_mismatch'].includes(rule.id)) ev.camera_people = ctx.camera.people;
    return ev;
  }

  function message(rule, s, state, f, extra = {}) {
    return {
      topic: T.events,
      payload: {
        id: s.event.id,
        type: rule.id,
        label: rule.label,
        state,
        ts: new Date(st.nowS * 1000).toISOString(),
        room,
        scenario: st.scenario,
        severity: s.event.severity,
        confidence: s.event.confidence,
        confidence_score: s.event.confidence_score,
        evidence: s.event.evidence,
        summary: s.event.summary,
        reasons: s.event.reasons,
        advice: adviceNow(rule, f || {}),
        ...extra,
      },
    };
  }

  // Refresh the event's numbers (evidence, confidence, summary) from the latest features.
  function refresh(rule, s, f, ctx) {
    const agree = rule.support.filter(([, fn]) => safe(fn, f, ctx)).length;
    const score = rule.support.length ? agree / rule.support.length : 1;
    s.event.confidence_score = Math.round(score * 100) / 100;
    s.event.confidence = confidenceLevel(score);
    s.event.evidence = evidenceFor(rule, f, ctx);
    s.event.summary = rule.summary(s.event.evidence);
  }

  function evaluate(f) {
    const out = [];
    for (const rule of RULES) {
      const ctx = context();                 // fresh each rule: earlier rules may have changed state
      const s = st.rules[rule.id] || (st.rules[rule.id] = { active: false, pendingSinceS: null, event: null });

      if (!s.active) {
        const blockedByHazard = hazardActive() && !rule.hazard && !rule.duringHazard;
        const allEnter = !blockedByHazard && rule.enter.every(([, fn]) => safe(fn, f, ctx));
        if (!allEnter) { s.pendingSinceS = null; continue; }
        if (s.pendingSinceS === null) s.pendingSinceS = st.nowS;
        const persist = rule.minDurationS ?? DEFAULT_PERSIST_S;
        if (st.nowS - s.pendingSinceS < persist) continue;
        // Start the event
        s.active = true;
        s.pendingSinceS = null;
        s.event = {
          id: `${rule.id}@${new Date(st.nowS * 1000).toISOString()}`,
          startedS: st.nowS,
          severity: rule.severityFor ? rule.severityFor(f, null) : rule.severity,
          reasons: rule.enter.map(([label]) => label),
        };
        refresh(rule, s, f, ctx);
        out.push(message(rule, s, 'started', f));
        continue;
      }

      // Active: check exit conditions first
      const exitHit = rule.exit.find(([, fn]) => safe(fn, f, ctx));
      if (exitHit) {
        refresh(rule, s, f, ctx);
        out.push(message(rule, s, 'ended', f, { reason: exitHit[0], duration_s: Math.round(st.nowS - s.event.startedS) }));
        s.active = false;
        s.event = null;
        continue;
      }
      // Still active: keep numbers fresh; tell the world only if severity changed
      const before = s.event.severity;
      s.event.severity = rule.severityFor ? rule.severityFor(f, before) : rule.severity;
      refresh(rule, s, f, ctx);
      if (s.event.severity !== before) out.push(message(rule, s, 'updated', f));
    }
    return out;
  }

  function endAll(reason) {
    const out = [];
    for (const rule of RULES) {
      const s = st.rules[rule.id];
      if (s && s.active) {
        out.push(message(rule, s, 'ended', st.last, { reason, duration_s: Math.round(st.nowS - s.event.startedS) }));
      }
    }
    return out;
  }

  // ---------- inputs ----------
  function onFeatures(f) {
    if (!f || typeof f !== 'object') return [];
    const nowS = Date.parse(f.ts) / 1000;
    if (!Number.isFinite(nowS)) return [];
    const out = [];
    // A new story: another scenario, or the same one played again (new run_id)
    const newRun = st.run && f.run_id && f.run_id !== st.run;
    if ((st.scenario !== null && f.scenario && f.scenario !== st.scenario) || newRun) {
      out.push(...endAll('scenario changed'));
      const { alarm, alarmInfo } = st;
      st = fresh();
      // A gas alarm is cleared only by the device that raised it, never by a restarted story
      if (alarm) { st.alarm = alarm; st.alarmInfo = alarmInfo; }
    }
    st.scenario = f.scenario || st.scenario;
    st.run = f.run_id || st.run;
    st.nowS = nowS;
    st.last = f;
    for (const sensor of [...(f.fault_flatline || []), ...(f.fault_jump || []), ...(f.fault_missing || [])]) st.faultAt[sensor] = nowS;
    if (f.fan_on) { if (st.fanOnSinceS === null) st.fanOnSinceS = nowS; } else { st.fanOnSinceS = null; }
    out.push(...evaluate(f));
    return out;
  }

  // The edge gas alarm: hazards start NOW, using the latest features for classification.
  function onSafety(msg) {
    if (!msg || typeof msg.alarm !== 'boolean') return [];
    // The edge sends an all-clear when a new scenario starts (it clears the retained alarm).
    // That is a fresh story, not the end of a leak: close old events quietly (no AI call).
    if (msg.reason === 'new scenario') {
      const out = endAll('scenario changed');
      st = fresh();
      return out;
    }
    st.alarm = msg.alarm;
    st.alarmInfo = msg;
    const t = Date.parse(msg.ts) / 1000;
    if (Number.isFinite(t) && t > st.nowS) st.nowS = t;
    return evaluate(st.last || {});
  }

  // Camera snapshot (Phase 4): number of people seen in the (blurred) photo.
  function onCamera(msg) {
    if (!msg || typeof msg.people_count !== 'number') return [];
    // Round 2 photos are stock images: their head count doesn't follow the simulated story,
    // so only a real camera (finale) may feed the people count.
    if (msg.source === 'stock_photo') return [];
    const t = Date.parse(msg.ts) / 1000;
    st.camera = { people: msg.people_count, atS: Number.isFinite(t) ? t : st.nowS };
    return st.last ? evaluate(st.last) : [];
  }

  // Routed by the last part of the topic, so the same code serves every room.
  function onMessage(topic, payload) {
    const kind = topics.kindOf(topic);
    if (kind === 'features') return onFeatures(payload);
    if (kind === 'safety') return onSafety(payload);
    if (kind === 'camera/snapshot') return onCamera(payload);
    return [];
  }

  // Active events right now (used by the AI context builder and the UI).
  function active() {
    return RULES.filter((r) => st.rules[r.id] && st.rules[r.id].active)
      .map((r) => message(r, st.rules[r.id], 'active', st.last).payload);
  }

  return { onFeatures, onSafety, onCamera, onMessage, active, state: () => st };
}

// A rule check must never crash the pipeline because a field is missing.
function safe(fn, f, ctx) {
  try { return Boolean(fn(f, ctx)); } catch (err) { return false; }
}

// Node-RED: one engine per room, kept in flow context.
function engineFor(flow, room = topics.DEFAULT_ROOM) {
  return per(flow, room, 'correlator', () => createEngine(room));
}

module.exports = { createEngine, engineFor };
