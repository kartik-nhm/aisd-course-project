const { getConfig, signAgentActorHeaders } = require('./security');

/**
 * HTTP client forwarding caller JWT + HMAC-SHA256 X-Agent-Actor provenance
 * to services/api-backend.
 */
async function callBackend({
  baseUrl,
  method = 'GET',
  path,
  query = null,
  body = undefined,
  token = '',
  toolName = 'mcp_tool',
  delegatedBy = 'anonymous',
  requestId = '',
  idempotencyKey = '',
  timeoutMs = 15000,
}) {
  const resolvedBase = (baseUrl || getConfig().BACKEND_API_URL).replace(/\/+$/, '');
  const url = new URL(`${resolvedBase}${path.startsWith('/') ? path : `/${path}`}`);

  if (query && typeof query === 'object') {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') {
        url.searchParams.set(k, String(v));
      }
    }
  }

  const { headers: actorHeaders } = signAgentActorHeaders({
    toolName,
    delegatedBy,
    requestId,
  });

  const headers = {
    Accept: 'application/json',
    ...actorHeaders,
  };

  if (token) {
    headers.Authorization = `Bearer ${token.replace(/^Bearer\s+/i, '').trim()}`;
  }
  if (idempotencyKey) {
    headers['Idempotency-Key'] = String(idempotencyKey);
  }
  if (body !== undefined && method.toUpperCase() !== 'GET') {
    headers['Content-Type'] = 'application/json';
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url.toString(), {
      method: method.toUpperCase(),
      headers,
      body: body !== undefined && method.toUpperCase() !== 'GET' ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });

    const text = await res.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { raw: text };
    }

    if (!res.ok) {
      const errMsg = parsed?.message || parsed?.error || `Backend request failed with HTTP ${res.status}`;
      return {
        ok: false,
        status: res.status,
        data: parsed,
        error: errMsg,
      };
    }

    return {
      ok: true,
      status: res.status,
      data: parsed,
      error: null,
    };
  } catch (err) {
    const isAbort = err?.name === 'AbortError';
    return {
      ok: false,
      status: isAbort ? 504 : 502,
      data: null,
      error: isAbort ? `Backend request timed out after ${timeoutMs}ms` : (err?.message || 'Backend unreachable'),
    };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { callBackend };
