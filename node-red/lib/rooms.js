// One Node-RED serves many rooms. Each room gets its own "slot" in flow context holding its
// correlation engine, room state, AI trigger, Promise Ledger and AI counters, so rooms never
// mix. Slots are created the first time a room speaks (plug in a device and it appears).
const { isRoomId } = require('./topics');

const MAX_ROOMS = 500;   // a guard against junk topics creating endless state

function slot(flow, room) {
  if (!isRoomId(room)) return null;
  let rooms = flow.get('rooms');
  if (!rooms) { rooms = new Map(); flow.set('rooms', rooms); }
  let s = rooms.get(room);
  if (!s) {
    if (rooms.size >= MAX_ROOMS) return null;
    s = {};
    rooms.set(room, s);
  }
  return s;
}

// The thing called `key` in this room's slot, created with make() the first time.
function per(flow, room, key, make) {
  const s = slot(flow, room);
  if (!s) throw new Error(`invalid or too many rooms: ${String(room).slice(0, 40)}`);
  if (!s[key]) s[key] = make();
  return s[key];
}

function list(flow) {
  const rooms = flow.get('rooms');
  return rooms ? [...rooms.keys()] : [];
}

module.exports = { slot, per, list, MAX_ROOMS };
