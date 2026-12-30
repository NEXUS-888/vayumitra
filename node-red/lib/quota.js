// Free-tier quota guard (BUILD_PLAN 4.6.1). Runs BEFORE every Gemini request.
//
// Google's free tier limits three things per model, per project:
//   RPM requests/minute, TPM input tokens/minute, RPD requests/day (resets midnight Pacific).
// We use at most 50% of each, persist the daily count (restarts don't reset it), switch to
// the fallback model when one is near a limit, and back off on HTTP 429.
// The gas alarm never depends on any of this: it runs on the edge.
const DEFAULTS = { rpm: 5, tpm: 100000, rpd: 100 };   // conservative, used when .env has no numbers
const MARGIN = 0.5;
const PENALTY = 0.8;                                    // after a 429, limits drop 20% for the day

function pacificDay(ms) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date(ms));
}

function createQuota({ models, margin = MARGIN, now = Date.now, store = null }) {
  const saved = (store && store.load()) || {};
  let state = {
    day: saved.day || pacificDay(now()),
    counts: saved.counts || {},
    learned: saved.learned || {},       // limits learned from 429 messages: { model: { rpd: 20 } }
    penalized: saved.penalized || {},
  };
  const mem = Object.fromEntries(models.map((m) => [m.name, { reqs: [], toks: [], pausedUntil: 0 }]));

  const persist = () => { if (store) store.save(state); };

  function rollover() {
    const day = pacificDay(now());
    if (day !== state.day) {
      state = { day, counts: {}, learned: state.learned, penalized: {} };
      persist();
    }
  }

  function limits(m) {
    const learned = state.learned[m.name] || {};
    const base = {
      rpm: Math.min(m.rpm || DEFAULTS.rpm, learned.rpm || Infinity),
      tpm: Math.min(m.tpm || DEFAULTS.tpm, learned.tpm || Infinity),
      rpd: Math.min(m.rpd || DEFAULTS.rpd, learned.rpd || Infinity),
    };
    const f = margin * (state.penalized[m.name] ? PENALTY : 1);
    return { rpm: Math.max(1, Math.floor(base.rpm * f)), tpm: Math.max(1, Math.floor(base.tpm * f)), rpd: Math.max(1, Math.floor(base.rpd * f)) };
  }

  function prune(name) {
    const cut = now() - 60_000;
    const s = mem[name];
    s.reqs = s.reqs.filter((t) => t > cut);
    s.toks = s.toks.filter((x) => x.t > cut);
  }

  function usage(name) {
    rollover();                      // a new day: the count starts again
    const m = models.find((x) => x.name === name);
    prune(name);
    const lim = limits(m);
    const s = mem[name];
    return {
      model: name,
      rpm_used: s.reqs.length, rpm_limit: lim.rpm,
      tpm_used: s.toks.reduce((a, x) => a + x.n, 0), tpm_limit: lim.tpm,
      rpd_used: state.counts[name] || 0, rpd_limit: lim.rpd,
    };
  }

  // Which model may we call now? { model } or { model: null, reason, waitS }
  function pick(estTokens, exclude = []) {
    rollover();
    let waitS = Infinity;
    let reason = 'quota';
    for (const m of models) {
      if (exclude.includes(m.name)) continue;
      const s = mem[m.name];
      const u = usage(m.name);
      if (s.pausedUntil > now()) { waitS = Math.min(waitS, (s.pausedUntil - now()) / 1000); reason = 'paused (429 or server error)'; continue; }
      if (u.rpd_used >= u.rpd_limit) { reason = 'daily limit'; continue; }
      if (u.rpm_used >= u.rpm_limit) { waitS = Math.min(waitS, (s.reqs[0] + 60_000 - now()) / 1000); continue; }
      if (u.tpm_used + estTokens > u.tpm_limit) { waitS = Math.min(waitS, s.toks.length ? (s.toks[0].t + 60_000 - now()) / 1000 : 60); continue; }
      return { model: m.name };
    }
    return { model: null, reason, waitS: Number.isFinite(waitS) ? Math.ceil(waitS) : 3600 };
  }

  function record(name, estTokens) {
    rollover();
    const t = now();
    mem[name].reqs.push(t);
    mem[name].toks.push({ t, n: estTokens });
    state.counts[name] = (state.counts[name] || 0) + 1;
    persist();
  }

  // Replace our estimate with the real prompt size from Gemini's usageMetadata.
  function correct(name, estTokens, actualTokens) {
    const entry = [...mem[name].toks].reverse().find((x) => x.n === estTokens);
    if (entry && typeof actualTokens === 'number') entry.n = actualTokens;
  }

  // HTTP 429: pause this model, learn the limit from the message, lower limits by 20% today.
  function on429(name, body) {
    const err = (body && body.error) || {};
    const text = JSON.stringify(err);
    const delayMatch = text.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/);
    const retryDelayS = delayMatch ? Math.ceil(Number(delayMatch[1])) : 60;
    mem[name].pausedUntil = now() + retryDelayS * 1000;
    const limitMatch = text.match(/limit:\s*(\d+)/);
    let learned = null;
    if (limitMatch) {
      const kind = /PerMinute/i.test(text) ? (/token/i.test(text) ? 'tpm' : 'rpm') : 'rpd';
      state.learned[name] = { ...(state.learned[name] || {}), [kind]: Number(limitMatch[1]) };
      learned = { [kind]: Number(limitMatch[1]) };
    }
    state.penalized[name] = true;
    persist();
    return { retryDelayS, learned };
  }

  // HTTP 5xx or timeout: Google's side is struggling. Skip this model for a minute (the other
  // model has its own servers), so we don't spend requests on calls that are likely to fail.
  // Not a quota problem, so limits stay as they are.
  const SERVER_COOLDOWN_S = 60;
  function onServerError(name) {
    mem[name].pausedUntil = Math.max(mem[name].pausedUntil || 0, now() + SERVER_COOLDOWN_S * 1000);
  }

  return { pick, record, correct, on429, onServerError, usage, all: () => models.map((m) => usage(m.name)), snapshot: () => JSON.parse(JSON.stringify(state)) };
}

// Build the model list from environment variables (.env). Empty values = safe defaults.
function modelsFromEnv(get) {
  const n = (k) => { const v = Number(get(k)); return Number.isFinite(v) && v > 0 ? v : undefined; };
  return [
    { name: get('GEMINI_MODEL') || 'gemini-3.5-flash', rpm: n('GEMINI_RPM_LIMIT'), tpm: n('GEMINI_TPM_LIMIT'), rpd: n('GEMINI_RPD_LIMIT') },
    { name: get('GEMINI_FALLBACK_MODEL') || 'gemini-3.5-flash-lite', rpm: n('GEMINI_FALLBACK_RPM_LIMIT'), tpm: n('GEMINI_FALLBACK_TPM_LIMIT'), rpd: n('GEMINI_FALLBACK_RPD_LIMIT') },
  ];
}

module.exports = { DEFAULTS, MARGIN, createQuota, modelsFromEnv, pacificDay };
