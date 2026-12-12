// Minimal Gemini REST client (generateContent). The API key is sent in a header, never in
// the URL, and is never logged. Unit tests replace this with a mock.
const BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

async function callGemini({ apiKey, model, body, timeoutMs = 15000 }) {
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE}/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const json = await res.json().catch(() => null);
    return { status: res.status, json, latencyMs: Date.now() - started };
  } catch (err) {
    return { status: 0, json: null, latencyMs: Date.now() - started, error: err.name === 'AbortError' ? 'timeout' : 'network error' };
  } finally {
    clearTimeout(timer);
  }
}

// The answer text (thinking parts, if any, are skipped).
function extractText(json) {
  const parts = (((json || {}).candidates || [])[0] || {}).content?.parts || [];
  return parts.filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('');
}

function promptTokens(json) {
  return json && json.usageMetadata ? json.usageMetadata.promptTokenCount : null;
}

module.exports = { callGemini, extractText, promptTokens };
