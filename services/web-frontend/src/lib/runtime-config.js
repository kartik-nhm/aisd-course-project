const normalizeBase = (value, fallback = '') => {
  const resolved = (value || fallback || '').trim();
  return resolved.endsWith('/') ? resolved.slice(0, -1) : resolved;
};

export const BACKEND_BASE_URL = normalizeBase(
  process.env.NEXT_PUBLIC_API_URL,
  'http://localhost:8080'
);

export const AI_BASE_URL = normalizeBase(
  process.env.NEXT_PUBLIC_AI_URL,
  'http://localhost:8000'
);

export const WEBSOCKET_URL = (process.env.NEXT_PUBLIC_WS_URL || 'ws://localhost:8080/telehealth-ws').trim();
export const JITSI_DOMAIN = (process.env.NEXT_PUBLIC_JITSI_DOMAIN || 'meet.codequantum.in').trim();
export const JITSI_EXTERNAL_API_URL = (process.env.NEXT_PUBLIC_JITSI_EXTERNAL_API_URL || 'https://meet.codequantum.in/external_api.js').trim();

export const backendUrl = (path) => `${BACKEND_BASE_URL}${path}`;
export const aiUrl = (path) => `${AI_BASE_URL}${path}`;
