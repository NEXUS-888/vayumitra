// The fan always runs on a timer, so nothing can leave it on forever. But if the air is still bad when
// the timer is about to end, the same order is sent again. No AI call: the decision still stands.
const NEEDS_FAN = ['poor_ventilation', 'cooking_fumes', 'stale_and_smog'];
const EARLY_S = 60;      // renew a minute early, so the fan never stops and starts
const DEFAULT_MIN = 15;  // when we don't know the timer (Node-RED was restarted while the fan ran)

// room: { fanOn, fanLocked, fanOrder: { duration_min, untilS } } (roomstate.js), active: active events
function renewFan(room, active, nowS, buildingHold) {
  const o = room.fanOrder;
  if (!room.fanOn || room.fanLocked || buildingHold) return null;
  if (o && nowS < o.untilS - EARLY_S) return null;
  if (!active.some((e) => NEEDS_FAN.includes(e.type))) return null;
  if (active.some((e) => e.severity === 'critical' || e.advice.forbid.includes('fan_on'))) return null;
  return { on: true, duration_min: o ? o.duration_min : DEFAULT_MIN, source: 'timer_renewed' };
}

module.exports = { renewFan };
