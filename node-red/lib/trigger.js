// When is the AI called? (BUILD_PLAN 4.6)  A few dozen calls a day, not thousands.
//   - Hazard starts: immediately (the alarm itself never waits; it is on the edge).
//   - Other event changes: wait 10 s to group events that start together, then at most
//     one call per 60 s. Only the latest change per event type is kept while waiting.
//   - Info-level events that END don't call the AI (fewer calls; the UI still shows them).
//   - A new note about the room, while something is wrong: right away.
//   - Questions from the Copilot UI: right away (the quota guard still applies).
// Times are simulation seconds, so replays call the AI at exactly the same moments.
const { per } = require('./rooms');
const { DEFAULT_ROOM } = require('./topics');

function createTrigger({ coalesceS = 10, minGapS = 60, room = DEFAULT_ROOM } = {}) {
  let pending = null;
  let lastCallS = -Infinity;

  const slim = (ev) => ({ type: ev.type, state: ev.state, severity: ev.severity, id: ev.id });

  function onEvent(ev, nowS) {
    if (!ev || !ev.type || ev.reason === 'scenario changed') return null;
    if (ev.state === 'ended' && !['warning', 'high', 'critical'].includes(ev.severity)) return null;   // minor endings: no call
    if (ev.severity === 'critical' && ev.state === 'started') {
      return { kind: 'event', room, hazard: true, changes: [slim(ev)], atS: nowS };
    }
    if (!pending) pending = { kind: 'event', room, hazard: false, changes: [], firstS: nowS };
    pending.changes = pending.changes.filter((c) => c.type !== ev.type).concat([slim(ev)]);
    return null;
  }

  function onTick(nowS) {
    if (!pending || nowS - pending.firstS < coalesceS || nowS - lastCallS < minGapS) return null;
    const batch = { ...pending, atS: nowS };
    pending = null;
    lastCallS = nowS;
    return batch;
  }

  function onQuestion(question, nowS) {
    return { kind: 'question', room, hazard: false, question: String(question).slice(0, 300), changes: [], atS: nowS };
  }

  // People changed their note about the room: decide again with it in mind
  function onNote(note, nowS) {
    return { kind: 'note', room, hazard: false, note: note || '', changes: [], atS: nowS };
  }

  function reset() { pending = null; lastCallS = -Infinity; }

  return { onEvent, onTick, onQuestion, onNote, reset };
}

function triggerFor(flow, room = DEFAULT_ROOM) {
  return per(flow, room, 'trigger', () => createTrigger({ room }));
}

module.exports = { createTrigger, triggerFor };
