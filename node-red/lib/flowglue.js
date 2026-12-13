// One-liners for the Node-RED function nodes in flows.json. Each finds the room from the MQTT
// topic (vayumitra/<room>/...) and hands the message to the real, unit-tested logic.
const topics = require('./topics');
const rooms = require('./rooms');
const { engineFor } = require('./correlate');
const { buildingFor } = require('./building');
const ai = require('./ai');

// features / gas alarm / camera from any room -> that room's event messages, plus a retained
// list of the room's active events (so a page opened mid-story shows them at once)
function correlate(msg, flow) {
  const room = topics.roomOf(msg.topic);
  if (!topics.isRoomId(room) || !rooms.slot(flow, room)) return [];
  const eng = engineFor(flow, room);
  const out = eng.onMessage(msg.topic, msg.payload);
  if (!out.length) return out;
  const active = eng.active().map((e) => ({ type: e.type, label: e.label, severity: e.severity,
    confidence: e.confidence, summary: e.summary, scenario: e.scenario }));
  return [...out, { topic: topics.forRoom(room).active, retain: true,
    payload: { ts: out[out.length - 1].payload.ts, room, scenario: eng.state().scenario, active } }];
}

// a room event -> building events (+ the retained "what is active now" list)
function building(msg, flow) {
  const b = buildingFor(flow);
  const out = b.onRoomEvent(msg.payload);
  if (!out.length) return [];
  const ts = out[out.length - 1].payload.ts;
  return [...out, { topic: topics.building.active, retain: true, payload: { ts, room: 'building', active: b.active() } }];
}

// the edge announces its room's name with each scenario message ("Kitchen")
function roomInfo(msg, flow) {
  const room = topics.roomOf(msg.topic);
  if (msg.payload && msg.payload.room_name) buildingFor(flow).onRoomInfo(room, { name: msg.payload.room_name });
}

const features = (msg, flow) => ai.onFeatures(msg.payload, flow, topics.roomOf(msg.topic));
const question = (msg, flow) => ai.onQuestion(msg.payload, flow, topics.roomOf(msg.topic));

// Node status text: active events per room, e.g. "kitchen: lpg_leak · room1: crowding"
function activeText(flow) {
  const parts = rooms.list(flow)
    .map((room) => [room, engineFor(flow, room).active().map((e) => e.type)])
    .filter(([, types]) => types.length)
    .map(([room, types]) => `${room}: ${types.join(', ')}`);
  return parts.join(' · ');
}

module.exports = { correlate, building, roomInfo, features, question, activeText };
