const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '[::1]']);

const normalizeBase = (value, fallback = '') => {
  const resolved = (value || fallback || '').trim();
  return resolved.endsWith('/') ? resolved.slice(0, -1) : resolved;
};

function isLoopbackHostname(hostname) {
  return LOOPBACK_HOSTS.has(String(hostname || '').toLowerCase());
}

/**
 * Resolves a service base URL so LAN devices (phones, tablets, other laptops)
 * automatically talk to the host machine they loaded the frontend from instead
 * of hitting their own loopback interface when env vars default to localhost.
 */
function resolveHostAwareUrl(configuredValue, defaultPort, defaultProtocol = 'http:', pathname = '') {
  const normalized = normalizeBase(configuredValue, `${defaultProtocol}//localhost:${defaultPort}${pathname}`);

  if (typeof window === 'undefined') {
    return normalized;
  }

  try {
    const parsed = new URL(normalized);
    if (!isLoopbackHostname(parsed.hostname)) {
      return normalizeBase(parsed.toString());
    }

    const activeHost = window.location.hostname || 'localhost';
    const isHttpsPage = window.location.protocol === 'https:';
    const targetProtocol =
      defaultProtocol === 'ws:' || defaultProtocol === 'wss:'
        ? (isHttpsPage ? 'wss:' : 'ws:')
        : (isHttpsPage ? 'https:' : 'http:');
    const targetPort = parsed.port || String(defaultPort);
    const targetPath = pathname || (parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '');

    return `${targetProtocol}//${activeHost}:${targetPort}${targetPath}`;
  } catch {
    return normalized;
  }
}

export function getBackendBaseUrl() {
  return resolveHostAwareUrl(process.env.NEXT_PUBLIC_API_URL, 8080, 'http:');
}

export function getAiBaseUrl() {
  return resolveHostAwareUrl(process.env.NEXT_PUBLIC_AI_URL, 8000, 'http:');
}

export function getWebsocketUrl() {
  return resolveHostAwareUrl(process.env.NEXT_PUBLIC_WS_URL, 8080, 'ws:', '/telehealth-ws');
}

export const BACKEND_BASE_URL = getBackendBaseUrl();
export const AI_BASE_URL = getAiBaseUrl();
export const WEBSOCKET_URL = getWebsocketUrl();
export const JITSI_DOMAIN = (process.env.NEXT_PUBLIC_JITSI_DOMAIN || 'meet.codequantum.in').trim();
export const JITSI_EXTERNAL_API_URL = (process.env.NEXT_PUBLIC_JITSI_EXTERNAL_API_URL || 'https://meet.codequantum.in/external_api.js').trim();

export const backendUrl = (path) => `${getBackendBaseUrl()}${path}`;
export const aiUrl = (path) => `${getAiBaseUrl()}${path}`;
