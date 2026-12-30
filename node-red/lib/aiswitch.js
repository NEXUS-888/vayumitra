// The AI switch on the pages: live Gemini, or recorded answers (replay). It starts as .env says
// (AI_MODE), also after a restart. Live switches itself off after an hour, so a forgotten switch
// can't use up the free daily calls. The quota guard and the three checks work as always.
const topics = require('./topics');

const LIVE_MIN = 60;

function createAiSwitch({ now = Date.now } = {}) {
  let choice = null;                 // made on a page: 'live' or 'replay'. null = as .env says
  let until = null;                  // when live ends by itself

  const inEnv = (env) => String(env.get('AI_MODE') || 'replay').toLowerCase();
  // No key: nothing to switch on. AI_MODE=record: a recording session, hands off.
  const canSwitch = (env) => Boolean(env.get('GEMINI_API_KEY')) && inEnv(env) !== 'record';

  function mode(env) {
    if (until !== null && now() >= until) { choice = null; until = null; }
    return choice || inEnv(env);
  }

  function set(msg, env) {
    if (!msg || typeof msg.live !== 'boolean' || !canSwitch(env)) return;
    const already = inEnv(env) === 'live';
    choice = msg.live === already ? null : msg.live ? 'live' : 'replay';
    until = choice === 'live' ? now() + LIVE_MIN * 60000 : null;
  }

  // What the pages show. Never contains the key.
  function status(env, quota) {
    const live = mode(env) === 'live' && canSwitch(env);
    const left = (m) => Math.max(0, m.rpd_limit - m.rpd_used);
    return {
      live, can_switch: canSwitch(env), until: until === null ? null : new Date(until).toISOString(),
      rooms: String(env.get('AI_LIVE_ROOMS') || '').split(',').map((r) => r.trim()).filter(topics.isRoomId),   // empty = every room
      calls_left: quota.all().reduce((sum, m) => sum + left(m), 0),
    };
  }

  return { mode, set, status };
}

module.exports = { createAiSwitch, LIVE_MIN };
