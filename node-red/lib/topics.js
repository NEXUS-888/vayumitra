// MQTT topics: the single source of truth, same list as edge/config.py (BUILD_PLAN section 5).
const ROOM = 'room1';
const BASE = `vayumitra/${ROOM}`;

module.exports = {
  ROOM,
  telemetry: `${BASE}/telemetry`,
  gas: `${BASE}/gas`,
  features: `${BASE}/features`,
  safety: `${BASE}/safety`,
  actuators: `${BASE}/actuators`,
  events: `${BASE}/events`,
  aiDecision: `${BASE}/ai/decision`,
  aiAudit: `${BASE}/ai/audit`,
  cmdFan: `${BASE}/cmd/fan`,
  cameraRequest: `${BASE}/camera/request`,
  cameraSnapshot: `${BASE}/camera/snapshot`,
  ask: `${BASE}/ask`,
  scenario: `${BASE}/scenario`,
  ledger: `${BASE}/ledger`,         // Promise Ledger: promises made and resolved
};
