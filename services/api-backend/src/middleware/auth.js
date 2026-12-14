const jwt = require('jsonwebtoken');
const { env } = require('../config/env');

const ROLE_CODES = {
  PATIENT: '01',
  DOCTOR: '02',
  PHARMACIST: '03',
};

const ROLE_CLAIMS = {
  [ROLE_CODES.PATIENT]: 'Patient',
  [ROLE_CODES.DOCTOR]: 'Doctor',
  [ROLE_CODES.PHARMACIST]: 'Pharmacist',
};

function normalizeRole(roleClaim) {
  const r = String(roleClaim || '').toLowerCase();
  if (r === 'patient' || r === '01') return 'patient';
  if (r === 'doctor' || r === '02') return 'doctor';
  if (r === 'pharmacist' || r === 'pharamcist' || r === '03') return 'pharmacist';
  if (r === 'admin' || r === '04') return 'admin';
  return 'unknown';
}

function attachAuth(req, _res, next) {
  const token = req.headers.token || req.headers.authorization?.replace('Bearer ', '');
  if (!token) {
    req.auth = null;
    return next();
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
    req.auth = null;
  }
  next();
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
 * Persists an immutable audit trail event without interrupting the caller flow.
 */
async function recordAuditLog({
  userId = 'anonymous',
  userRole = 'unknown',
  action,
  resourceType,
  resourceId = '',
  details = {},
} = {}) {
  try {
    const AuditLog = require('../models/AuditLog');
    return await AuditLog.create({
      userId: String(userId || 'anonymous'),
      userRole: String(userRole || 'unknown'),
      action: String(action || 'UNKNOWN'),
      resourceType: String(resourceType || 'Unknown'),
      resourceId: String(resourceId || ''),
      details: details || {},
      timestamp: new Date(),
    });
  } catch (err) {
    console.warn('[AuditLog] Failed to record audit entry:', err.message);
    return null;
  }
}

module.exports = {
  attachAuth,
  requireAuth,
  requireRoleIfAuthenticated,
  recordAuditLog,
  ROLE_CODES,
  ROLE_CLAIMS,
  normalizeRole,
};
