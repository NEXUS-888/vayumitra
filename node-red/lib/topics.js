// MQTT topics: the single source of truth, same list as edge/config.py (BUILD_PLAN section 5).
//
// Every room has the same set of topics under  vayumitra/<room>/...  so adding a room is just
// starting one more edge device with a new ROOM_ID. Node-RED subscribes with a wildcard
// (vayumitra/+/features) and reads the room back from the topic.
const PREFIX = 'vayumitra';
const DEFAULT_ROOM = 'room1';
const BUILDING = 'building';   // reserved: building-level messages, not a room

// A room id is a short plain name: letters, digits, - and _. No MQTT wildcards or slashes,
// and never an object key like __proto__ (state is kept per room).
const ROOM_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
const RESERVED = new Set([BUILDING, 'constructor', 'prototype', 'hasOwnProperty', 'toString']);
function isRoomId(id) {
  return typeof id === 'string' && ROOM_RE.test(id) && !RESERVED.has(id);
}

function forRoom(room) {
  const base = `${PREFIX}/${room}`;
  return {
    ROOM: room,
    telemetry: `${base}/telemetry`,
    gas: `${base}/gas`,
    features: `${base}/features`,
    safety: `${base}/safety`,
    actuators: `${base}/actuators`,
    events: `${base}/events`,
    aiDecision: `${base}/ai/decision`,
    aiAudit: `${base}/ai/audit`,
    cmdFan: `${base}/cmd/fan`,
    cameraRequest: `${base}/camera/request`,
    cameraSnapshot: `${base}/camera/snapshot`,
    ask: `${base}/ask`,
    scenario: `${base}/scenario`,
    ledger: `${base}/ledger`,         // Promise Ledger: promises made and resolved
    active: `${base}/active`,         // retained: the room's active events right now
  };
}

// 'vayumitra/kitchen/ai/decision' -> 'kitchen'  (null if it isn't a VayuMitra topic)
function roomOf(topic) {
  const parts = String(topic || '').split('/');
  return parts[0] === PREFIX && parts[1] ? parts[1] : null;
}

// 'vayumitra/kitchen/ai/decision' -> 'ai/decision'
function kindOf(topic) {
  return String(topic || '').split('/').slice(2).join('/');
}

module.exports = {
  ...forRoom(DEFAULT_ROOM),          // single-room code and older tests keep working
  DEFAULT_ROOM,
  forRoom,
  roomOf,
  kindOf,
  isRoomId,
  building: {
    events: `${PREFIX}/${BUILDING}/events`,   // building event lifecycle (building.js)
    active: `${PREFIX}/${BUILDING}/active`,   // retained: what is active right now, for pages opened later
    aiSwitchSet: `${PREFIX}/${BUILDING}/aiswitch/set`,       // from a page: {"live": true}
    aiSwitchState: `${PREFIX}/${BUILDING}/aiswitch/state`,   // retained: what the pages show (aiswitch.js)
  },
};
