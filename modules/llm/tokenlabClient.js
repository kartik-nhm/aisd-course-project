/**
 * Shared AMD TokenLab chat client with model fallback.
 *
 * TokenLab models run on shared GPUs whose capacity changes minute to minute, so a call
 * tries the primary model first and moves to the next model when one is busy, failing,
 * slow or returns nothing. When every model fails it returns null and the caller uses
 * its own non-AI fallback. It never invents an answer.
 *
 * Model order: the `model` passed in (or TOKENLAB_MODEL), then TOKENLAB_FALLBACK_MODELS
 * (comma separated, default "DeepSeek-V4-Flash,Gemma-4-31B-IT").
 */
const DEFAULT_BASE = 'https://api.tokenlab.amd.com/v1';
const DEFAULT_PRIMARY = 'Qwen3.8-27B';
const DEFAULT_FALLBACKS = 'DeepSeek-V4-Flash,Gemma-4-31B-IT';

function modelChain(primary) {
  const raw = process.env.TOKENLAB_FALLBACK_MODELS ?? DEFAULT_FALLBACKS;
  const list = [primary || process.env.TOKENLAB_MODEL || DEFAULT_PRIMARY, ...String(raw).split(',')]
    .map((m) => String(m || '').trim())
    .filter(Boolean);
  return [...new Set(list)];
}

/** Moves on to the next model for these outcomes; anything else is also treated as a failure. */
const RETRYABLE_STATUS = new Set([404, 408, 409, 425, 429, 500, 502, 503, 504]);

async function callOnce({ endpoint, apiKey, model, messages, maxTokens, temperature, timeoutMs, signal, extraBody }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`timed out after ${timeoutMs}ms`)), timeoutMs);
  const onParentAbort = () => controller.abort(new Error('cancelled'));
  if (signal) {
    if (signal.aborted) throw new Error('cancelled');
    signal.addEventListener('abort', onParentAbort, { once: true });
  }
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        messages,
        max_tokens: maxTokens,
        temperature,
        reasoning_effort: 'none',
        ...(extraBody || {}),
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, reason: `HTTP ${res.status}`, retryable: RETRYABLE_STATUS.has(res.status) || res.status >= 500 };
    }
    const json = await res.json();
    const choice = json?.choices?.[0] || {};
    const content = String(choice?.message?.content || '').trim();
    if (!content) return { ok: false, reason: `empty reply (finish_reason=${choice.finish_reason || 'unknown'})`, retryable: true };
    return { ok: true, content, finishReason: choice.finish_reason || '' };
  } catch (err) {
    if (signal?.aborted) throw new Error('cancelled');
    return { ok: false, reason: err?.name === 'AbortError' ? `timed out after ${timeoutMs}ms` : (err?.message || 'network error'), retryable: true };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onParentAbort);
  }
}

/**
 * @returns {Promise<null | { content: string, model: string, finishReason: string, attempts: Array }>}
 */
async function tokenlabChat({
  messages,
  apiKey = process.env.TOKENLAB_API_KEY,
  apiBase = process.env.TOKENLAB_API_BASE || DEFAULT_BASE,
  model,
  maxTokens = 400,
  temperature = 0.1,
  timeoutMs = 20000,
  totalBudgetMs = 45000,
  signal = null,
  label = 'TokenLab',
  extraBody = null,
} = {}) {
  if (!apiKey || !Array.isArray(messages) || messages.length === 0) return null;
  const endpoint = `${String(apiBase).replace(/\/+$/, '')}/chat/completions`;
  const started = Date.now();
  const attempts = [];

  for (const candidate of modelChain(model)) {
    const remaining = totalBudgetMs - (Date.now() - started);
    if (remaining < 1500) break;
    let outcome;
    try {
      outcome = await callOnce({
        endpoint, apiKey, model: candidate, messages, maxTokens, temperature,
        timeoutMs: Math.min(timeoutMs, remaining), signal, extraBody,
      });
    } catch (err) {
      // The caller cancelled (for example the user stopped the request): stop trying models.
      attempts.push({ model: candidate, ok: false, reason: err.message });
      return null;
    }
    attempts.push({ model: candidate, ok: outcome.ok, reason: outcome.reason || '' });
    if (outcome.ok) {
      if (attempts.length > 1) {
        console.warn(`[${label}] answered by fallback model ${candidate} after: ${attempts.slice(0, -1).map((a) => `${a.model} (${a.reason})`).join(', ')}`);
      }
      return { content: outcome.content, model: candidate, finishReason: outcome.finishReason, attempts };
    }
    console.warn(`[${label}] ${candidate} failed: ${outcome.reason}`);
    if (!outcome.retryable) break;
  }
  console.warn(`[${label}] no model answered; using the non-AI fallback.`);
  return null;
}

module.exports = { tokenlabChat, modelChain };
