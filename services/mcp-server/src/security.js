const crypto = require('crypto');
const path = require('path');
const dotenv = require('dotenv');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config();

const DEV_JWT_SECRET = 'smart_telehealth_dev_secret_key_123';
const DEV_AGENT_SIGNING_SECRET = 'smart_telehealth_dev_agent_secret_123';

function getConfig() {
  return {
    BACKEND_API_URL: (process.env.BACKEND_API_URL || 'http://localhost:8080').replace(/\/+$/, ''),
    JWT_SECRET: process.env.JWT_SECRET || DEV_JWT_SECRET,
    AGENT_SIGNING_SECRET: process.env.AGENT_SIGNING_SECRET || DEV_AGENT_SIGNING_SECRET,
    MCP_PORT: Number(process.env.MCP_PORT || 8090),
    STRICT_RBAC: process.env.STRICT_RBAC === 'true',
  };
}

function normalizeRole(roleClaim) {
  const r = String(roleClaim || '').toLowerCase();
  if (r === 'patient' || r === '01') return 'patient';
  if (r === 'doctor' || r === '02') return 'doctor';
  if (r === 'pharmacist' || r === 'pharamcist' || r === '03') return 'pharmacist';
  if (r === 'admin' || r === '04') return 'admin';
  return 'unknown';
}

/**
 * Verifies a caller JWT (without trusting unverified claims).
 */
function verifyBearerToken(rawAuthOrToken) {
  const raw = String(rawAuthOrToken || '').trim();
  const token = raw.replace(/^Bearer\s+/i, '').trim();
  if (!token) {
    return { provided: false, valid: false, auth: null, token: '' };
  }

  try {
    const decoded = jwt.verify(token, getConfig().JWT_SECRET);
    return {
      provided: true,
      valid: true,
      token,
      auth: {
        subject: decoded.sub || decoded.phone || decoded.email || '',
        name: decoded.name || '',
        role: normalizeRole(decoded.role),
        roleCode: decoded.roleCode || decoded.role || '',
        email: decoded.email || '',
        phone: decoded.phone || '',
      },
    };
  } catch (err) {
    return {
      provided: true,
      valid: false,
      auth: null,
      token: '',
      error: err.message || 'Invalid or expired authentication token',
    };
  }
}

/**
 * Generates HMAC-SHA256 delegated-actor provenance headers matching
 * services/api-backend/src/middleware/auth.js `verifyAgentActor`.
 */
function signAgentActorHeaders({ toolName, delegatedBy = 'anonymous', requestId = '', timestamp = Date.now() }) {
  const payload = {
    delegated: true,
    toolName: String(toolName || 'unknown_tool'),
    delegatedBy: String(delegatedBy || 'anonymous'),
    requestId: String(requestId || uuidv4()),
    timestamp,
  };

  const actorHeader = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
  const signature = crypto
    .createHmac('sha256', getConfig().AGENT_SIGNING_SECRET)
    .update(actorHeader)
    .digest('hex');

  return {
    actorPayload: payload,
    headers: {
      'X-Agent-Actor': actorHeader,
      'X-Agent-Signature': signature,
    },
  };
}

/**
 * Wraps untrusted EHR/chat/transcript strings in strict XML delimiters
 * while neutralizing any embedded delimiter breakout attempts.
 */
function wrapUntrustedData(rawText, source = 'external') {
  const safeSource = String(source || 'external').replace(/[^a-zA-Z0-9_.:-]/g, '_');
  const text = String(rawText ?? '');
  const escaped = text
    .replace(/<\/untrusted_clinical_data/gi, '&lt;/untrusted_clinical_data')
    .replace(/<untrusted_clinical_data/gi, '&lt;untrusted_clinical_data');
  return `<untrusted_clinical_data source="${safeSource}">\n${escaped}\n</untrusted_clinical_data>`;
}

function maskPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 4) return '[REDACTED_PHONE]';
  return `${'*'.repeat(Math.max(4, digits.length - 4))}${digits.slice(-4)}`;
}

function pseudonymizePatientRef(phone) {
  const normalized = String(phone || '').trim();
  if (!normalized) return 'pt_unknown';
  const digest = crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 10);
  return `pt_${digest}`;
}

/**
 * Strips raw phone numbers and emails from free-text summaries before LLM exposure.
 */
function redactPiiText(text) {
  return String(text || '')
    .replace(/(?:\+?\d{1,3}[\s-]?)?(?:\d[\s-]?){10,12}/g, '[REDACTED_PHONE]')
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[REDACTED_EMAIL]');
}

function generateIdempotencyKey(prefix = 'mcp') {
  return `${prefix}-${uuidv4()}`;
}

module.exports = {
  getConfig,
  normalizeRole,
  verifyBearerToken,
  signAgentActorHeaders,
  wrapUntrustedData,
  maskPhone,
  pseudonymizePatientRef,
  redactPiiText,
  generateIdempotencyKey,
};
