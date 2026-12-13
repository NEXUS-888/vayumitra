// Building-level correlation: looks ACROSS rooms, to find what no single room can see.
//
//  1. Gas or smoke in any room -> a BUILDING ALERT. Every room is told where the danger is,
//     and no fan is switched in ANY room while it lasts (LPG drifts into the next room, and
//     switching electrics can spark). The edge alarm in the source room already fired by itself.
//  2. The same problem in 2 or more rooms at once -> a SHARED CAUSE. PM2.5 rising in several
//     rooms with windows open is the city's air, not your room: close windows everywhere.
//     Stale air in several rooms points at the building's fresh-air supply, not each room.
//
// Input: the per-room event messages from correlate.js. Output: building event messages on
// vayumitra/building/events, with the same started / updated / ended lifecycle.
const topics = require('./topics');

const MIN_ROOMS = 2;
const SILENCE_MS = 120000;     // a room that sends nothing for 2 minutes counts as offline
const HAZARDS = ['lpg_leak', 'smoke_fire'];

// Problems that point at a building-wide cause when they show up in several rooms at once.
const SHARED = {
  outdoor_pollution: {
    label: 'Polluted outdoor air',
    summary: (names) => `PM2.5 is rising in ${names} at the same time, with windows open: the dust is coming from outside, not from any one room.`,
    advice: 'Close the windows in every room; run AC on recirculation; open them again when outdoor air improves.',
  },
  poor_ventilation: {
    label: 'Weak ventilation in several rooms',
    summary: (names) => `CO2 is building up in ${names} at the same time.`,
    advice: 'Check the building\'s fresh-air supply first (central ventilation, corridor vents), then each room.',
  },
  heat_discomfort: {
    label: 'Building heat load',
    summary: (names) => `${names} are uncomfortably hot at the same time.`,
    advice: 'Shade sun-facing windows and use AC in the rooms people are in; avoid opening windows to hot outdoor air.',
  },
  muggy_air: {
    label: 'Humid weather',
    summary: (names) => `${names} have damp, muggy air at the same time.`,
    advice: 'Use AC in dry mode in the rooms people are in and keep windows shut; a fan will not help.',
  },
};

function joinNames(names) {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

function createBuilding({ minRooms = MIN_ROOMS } = {}) {
  const roomEvents = new Map();   // room -> Map(type -> latest event)
  const names = new Map();        // room -> display name ("Kitchen")
  const current = new Map();      // building event type -> { id, rooms, payload }

  const nameOf = (room) => names.get(room) || room;
  const lastSeen = new Map();     // room -> wall-clock ms of its latest message
  const offline = new Set();      // rooms that went quiet

  function onRoomInfo(room, info) {
    if (!topics.isRoomId(room) || !info || typeof info.name !== 'string' || !info.name.trim()) return;
    names.set(room, info.name.trim().slice(0, 40));
  }

  // What the building events SHOULD be right now: type -> sorted list of rooms
  function wanted() {
    const out = new Map();
    const roomsWith = (types) => [...roomEvents.entries()]
      .filter(([, evs]) => types.some((t) => evs.has(t))).map(([room]) => room).sort();
    const gasRooms = roomsWith(HAZARDS);
    if (gasRooms.length) out.set('building_gas_alert', gasRooms);
    for (const type of Object.keys(SHARED)) {
      const rooms = roomsWith([type]);
      if (rooms.length >= minRooms) out.set(`shared_${type}`, rooms);
    }
    return out;
  }

  function describe(type, rooms) {
    const list = joinNames(rooms.map(nameOf));
    if (type === 'building_gas_alert') {
      const smoke = rooms.some((r) => roomEvents.get(r).has('smoke_fire'));
      const quiet = rooms.filter((r) => offline.has(r)).map(nameOf);
      const note = quiet.length ? ` The ${joinNames(quiet)} device has stopped reporting: this is its last known state.` : '';
      return {
        label: smoke ? 'Smoke in the building' : 'Gas leak in the building',
        severity: 'critical',
        summary: (smoke ? `Smoke and heat in ${list}: possible fire.` : `Gas leak in ${list}.`) + note,
        advice: smoke
          ? `Everyone: leave the building now, away from ${list}; close doors behind you; call 101 (fire) or 112. Fans in every room stay as they are.`
          : `Everyone: do not switch anything on or off in any room, no flames; leave calmly, away from ${list}; call the LPG helpline 1906.`,
      };
    }
    const s = SHARED[type.replace(/^shared_/, '')];
    return { label: s.label, severity: 'warning', summary: s.summary(list), advice: s.advice };
  }

  function message(type, rooms, state, ts, id, desc = describe(type, rooms)) {
    return {
      topic: topics.building.events,
      payload: { id, type, state, ts, room: 'building', rooms, room_names: rooms.map(nameOf), ...desc },
    };
  }

  function evaluate(ts) {
    const out = [];
    const want = wanted();
    for (const [type, rooms] of want) {
      const cur = current.get(type);
      if (!cur) {
        const id = `${type}@${ts}`;
        const desc = describe(type, rooms);
        current.set(type, { id, rooms, desc });
        out.push(message(type, rooms, 'started', ts, id, desc));
      } else {
        const desc = describe(type, rooms);
        if (cur.rooms.join() === rooms.join() && cur.desc.summary === desc.summary) continue;
        cur.rooms = rooms;
        cur.desc = desc;
        out.push(message(type, rooms, 'updated', ts, cur.id, desc));
      }
    }
    for (const [type, cur] of [...current]) {
      if (want.has(type)) continue;
      current.delete(type);
      // keep the last description: "ended: gas leak in Kitchen"
      out.push(message(type, cur.rooms, 'ended', ts, cur.id, cur.desc));
    }
    return out;
  }

  function onRoomEvent(ev) {
    if (!ev || typeof ev !== 'object' || !topics.isRoomId(ev.room) || typeof ev.type !== 'string') return [];
    if (!roomEvents.has(ev.room)) roomEvents.set(ev.room, new Map());
    const evs = roomEvents.get(ev.room);
    if (ev.state === 'ended') evs.delete(ev.type);
    else if (['started', 'updated', 'active'].includes(ev.state)) evs.set(ev.type, ev);
    else return [];
    if (!evs.size) roomEvents.delete(ev.room);
    return evaluate(ev.ts || new Date().toISOString());
  }

  // A room's device is alive: note the time; if it had gone quiet, take back the offline note.
  function touch(room, nowMs) {
    if (!topics.isRoomId(room)) return [];
    lastSeen.set(room, nowMs);
    if (!offline.delete(room)) return [];
    return evaluate(new Date(nowMs).toISOString());
  }

  // Watchdog (every few seconds): a room silent for 2 minutes is offline. Its comfort events are
  // dropped (they can't be confirmed any more), but a gas or smoke alert STAYS until the room
  // itself reports it is over: a dead device is no proof that the leak stopped.
  function expire(nowMs, silenceMs = SILENCE_MS) {
    let changed = false;
    for (const [room, t] of lastSeen) {
      if (nowMs - t <= silenceMs || offline.has(room)) continue;
      offline.add(room);
      changed = true;
      const evs = roomEvents.get(room);
      if (!evs) continue;
      for (const type of [...evs.keys()]) if (!HAZARDS.includes(type)) evs.delete(type);
      if (!evs.size) roomEvents.delete(room);
    }
    return changed ? evaluate(new Date(nowMs).toISOString()) : [];
  }

  // While a building alert is on, no fan is switched in ANY room (the AI policy enforces it).
  const fanHold = () => current.has('building_gas_alert');
  const active = () => [...current].map(([type, cur]) => message(type, cur.rooms, 'active', null, cur.id, cur.desc).payload);

  return { onRoomEvent, onRoomInfo, touch, expire, fanHold, active, nameOf, isOffline: (r) => offline.has(r) };
}

// Node-RED: one building per flow.
function buildingFor(flow) {
  let b = flow.get('building');
  if (!b) { b = createBuilding(); flow.set('building', b); }
  return b;
}

module.exports = { createBuilding, buildingFor, HAZARDS, SHARED };
