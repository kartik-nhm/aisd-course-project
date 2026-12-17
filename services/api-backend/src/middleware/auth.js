const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { env } = require('../config/env');

const AGENT_ACTOR_MAX_AGE_MS = 5 * 60 * 1000;
const CRITICAL_AUDIT_ACTIONS = new Set([
  'SIGN_PRESCRIPTION',
  'UPDATE_PHARMACY_INVENTORY',
  'PATCH_PHARMACY_INVENTORY',
  'UPDATE_ALERT_STATUS',
  'ADD_PHARMACY_INVENTORY',
  'DELETE_PHARMACY_INVENTORY',
]);

const ROLE_CODES = {
  PATIENT: '01',
  DOCTOR: '02',
  PHARMACIST: '03',
  ADMIN: '04',
};

const ROLE_CLAIMS = {
  [ROLE_CODES.PATIENT]: 'Patient',
  [ROLE_CODES.DOCTOR]: 'Doctor',
  [ROLE_CODES.PHARMACIST]: 'Pharmacist',
  [ROLE_CODES.ADMIN]: 'Admin',
};

function normalizeRole(roleClaim) {
  const r = String(roleClaim || '').toLowerCase();
  if (r === 'patient' || r === '01') return 'patient';
  if (r === 'doctor' || r === '02') return 'doctor';
  if (r === 'pharmacist' || r === 'pharamcist' || r === '03') return 'pharmacist';
  if (r === 'admin' || r === '04') return 'admin';
  return 'unknown';
}

function parseActorTimestamp(rawTimestamp) {
  if (typeof rawTimestamp === 'number' && Number.isFinite(rawTimestamp)) {
    return rawTimestamp < 1e12 ? rawTimestamp * 1000 : rawTimestamp;
  }
  if (typeof rawTimestamp === 'string' && rawTimestamp.trim()) {
    const asNum = Number(rawTimestamp);
    if (Number.isFinite(asNum)) {
      return asNum < 1e12 ? asNum * 1000 : asNum;
    }
    const parsed = Date.parse(rawTimestamp);
    return Number.isNaN(parsed) ? NaN : parsed;
  }
  return NaN;
}

/**
 * Verifies optional HMAC-SHA256 delegated agent provenance headers:
 * X-Agent-Actor (base64 JSON) + X-Agent-Signature (hex HMAC-SHA256 over X-Agent-Actor).
 */
function verifyAgentActor(req, res, next) {
  const actorHeader = req.headers['x-agent-actor'];
  const signatureHeader = req.headers['x-agent-signature'];

  if (actorHeader === undefined && signatureHeader === undefined) {
    req.agentActor = null;
    return next();
  }

  if (!actorHeader || !signatureHeader) {
    return res.status(401).json({ message: 'Invalid or incomplete agent actor provenance headers' });
  }

  try {
    const expectedSig = crypto
      .createHmac('sha256', env.AGENT_SIGNING_SECRET)
      .update(String(actorHeader))
      .digest('hex');

    const providedBuf = Buffer.from(String(signatureHeader).trim().toLowerCase(), 'utf8');
    const expectedBuf = Buffer.from(expectedSig.toLowerCase(), 'utf8');

    if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
      return res.status(401).json({ message: 'Invalid agent actor signature' });
    }

    const decodedJson = Buffer.from(String(actorHeader), 'base64').toString('utf8');
    const parsed = JSON.parse(decodedJson);

    if (!parsed || typeof parsed !== 'object' || !parsed.toolName) {
      return res.status(401).json({ message: 'Malformed agent actor payload' });
    }

    const tsMs = parseActorTimestamp(parsed.timestamp);
    if (Number.isNaN(tsMs)) {
      return res.status(401).json({ message: 'Agent actor timestamp missing or invalid' });
    }

    const ageMs = Date.now() - tsMs;
    if (ageMs > AGENT_ACTOR_MAX_AGE_MS || tsMs - Date.now() > AGENT_ACTOR_MAX_AGE_MS) {
      return res.status(401).json({ message: 'Agent actor header expired' });
    }

    req.agentActor = {
      delegated: parsed.delegated !== false,
      toolName: String(parsed.toolName),
      delegatedBy: String(parsed.delegatedBy || req.auth?.subject || ''),
      requestId: String(parsed.requestId || ''),
      timestamp: parsed.timestamp,
    };

    return next();
  } catch (_err) {
    return res.status(401).json({ message: 'Invalid agent actor header' });
  }
}

function attachAuth(req, res, next) {
  const hasTokenHeader = req.headers.token !== undefined || req.headers.authorization !== undefined;
  const rawAuth = req.headers.authorization;
  const bearerToken = typeof rawAuth === 'string'
    ? rawAuth.replace(/^Bearer\s+/i, '').trim()
    : '';
  const token = (req.headers.token ? String(req.headers.token).trim() : '') || bearerToken;

  if (!hasTokenHeader) {
    req.auth = null;
    return verifyAgentActor(req, res, next);
  }

  if (!token) {
    return res.status(401).json({ message: 'Invalid or expired authentication token' });
  }

  try {
    const decoded = jwt.verify(token, env.JWT_SECRET);
    req.auth = {
      token,
      subject: decoded.sub || decoded.phone || decoded.email,
      name: decoded.name || '',
      role: normalizeRole(decoded.role),
      roleCode: decoded.roleCode || decoded.role,
      email: decoded.email,
      phone: decoded.phone,
    };
  } catch (_e) {
    return res.status(401).json({ message: 'Invalid or expired authentication token' });
  }

  return verifyAgentActor(req, res, next);
}

function requireAuth(allowedRoles = []) {
  return (req, res, next) => {
    if (!req.auth) {
      return res.status(401).json({ message: 'Authentication required' });
    }
    if (allowedRoles.length > 0 && !allowedRoles.includes(req.auth.role)) {
      return res.status(403).json({ message: 'Forbidden: Insufficient privileges' });
    }
    next();
  };
}

/**
 * Hard clinical boundary: prohibits autonomous/delegated agents from signing prescriptions.
 */
function requireHumanDoctor(req, res, next) {
  if (!req.auth) {
    return res.status(401).json({ message: 'Authentication required' });
  }
  if (!['doctor', 'admin'].includes(req.auth.role)) {
    return res.status(403).json({ message: 'Forbidden: Insufficient privileges' });
  }
  if (req.agentActor?.delegated === true) {
    return res.status(403).json({
      message: 'Forbidden: Autonomous agents cannot sign clinical prescriptions; human doctor approval required.',
    });
  }
  return next();
}

/**
 * Enforces allowedRoles when req.auth is present (returning 403 on role mismatch).
 * When unauthenticated, rejects with 401 only if env.STRICT_RBAC is enabled.
 */
function requireRoleIfAuthenticated(allowedRoles = []) {
  return (req, res, next) => {
    if (!req.auth) {
      if (env.STRICT_RBAC) {
        return res.status(401).json({ message: 'Authentication required' });
      }
      return next();
    }
    if (allowedRoles.length > 0 && !allowedRoles.includes(req.auth.role)) {
      return res.status(403).json({ message: 'Forbidden: Insufficient privileges' });
    }
    next();
  };
}

/**
 * Persists an immutable audit trail event; supports fail-closed mode for critical clinical/inventory writes.
 */
async function recordAuditLog({
  userId = 'anonymous',
  userRole = 'unknown',
  action,
  resourceType,
  resourceId = '',
  details = {},
  agentActor = null,
  failClosed = false,
} = {}) {
  const normalizedAction = String(action || 'UNKNOWN');
  const shouldFailClosed =
    failClosed === true || (failClosed !== false && CRITICAL_AUDIT_ACTIONS.has(normalizedAction));

  try {
    const AuditLog = require('../models/AuditLog');
    return await AuditLog.create({
      userId: String(userId || 'anonymous'),
      userRole: String(userRole || 'unknown'),
      action: normalizedAction,
      resourceType: String(resourceType || 'Unknown'),
      resourceId: String(resourceId || ''),
      details: details || {},
      agentDelegated: Boolean(agentActor?.delegated),
      agentTool: agentActor?.toolName ? String(agentActor.toolName) : '',
      agentRequestId: agentActor?.requestId ? String(agentActor.requestId) : '',
      timestamp: new Date(),
    });
  } catch (err) {
    console.warn('[AuditLog] Failed to record audit entry:', err.message);
    if (shouldFailClosed) {
      throw new Error(`Audit log persistence failed (fail-closed): ${err.message}`);
    }
    return null;
  }
}

module.exports = {
  attachAuth,
  verifyAgentActor,
  requireAuth,
  requireHumanDoctor,
  requireRoleIfAuthenticated,
  recordAuditLog,
  ROLE_CODES,
  ROLE_CLAIMS,
  normalizeRole,
};
