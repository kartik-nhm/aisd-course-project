/**
 * VACP Shared Protocol Contract — Structured Error Codes & Helpers
 * CommonJS source with ESM re-exports via errors.mjs.
 */

const VACP_ERROR_CODES = Object.freeze({
  UNKNOWN_ACTION: 'UNKNOWN_ACTION',
  ACTION_DISABLED: 'ACTION_DISABLED',
  STALE_SNAPSHOT: 'STALE_SNAPSHOT',
  INVALID_PARAMS: 'INVALID_PARAMS',
  FORBIDDEN_ROLE: 'FORBIDDEN_ROLE',
  CLINICAL_SIGN_BLOCKED: 'CLINICAL_SIGN_BLOCKED',
  UNKNOWN_DATA_HANDLE: 'UNKNOWN_DATA_HANDLE',
  CONFIRMATION_REQUIRED: 'CONFIRMATION_REQUIRED',
});

const DEFAULT_ERROR_MESSAGES = Object.freeze({
  [VACP_ERROR_CODES.UNKNOWN_ACTION]: 'Requested VACP action is not registered in the active Capability Graph.',
  [VACP_ERROR_CODES.ACTION_DISABLED]: 'Requested VACP action is currently disabled in this UI state.',
  [VACP_ERROR_CODES.STALE_SNAPSHOT]: 'UI state has changed since the expected snapshotId; refresh state before retrying.',
  [VACP_ERROR_CODES.INVALID_PARAMS]: 'Parameters failed VACP schema validation.',
  [VACP_ERROR_CODES.FORBIDDEN_ROLE]: 'Caller role is not authorized to access this VACP resource or action.',
  [VACP_ERROR_CODES.CLINICAL_SIGN_BLOCKED]: 'Autonomous or delegated agents are prohibited from signing clinical prescriptions; human physician action is required.',
  [VACP_ERROR_CODES.UNKNOWN_DATA_HANDLE]: 'Requested VACP dataHandleId is not registered.',
  [VACP_ERROR_CODES.CONFIRMATION_REQUIRED]: 'Write action requires explicit human confirmation before execution.',
});

const RECOVERABLE_ERROR_CODES = new Set([
  VACP_ERROR_CODES.UNKNOWN_ACTION,
  VACP_ERROR_CODES.ACTION_DISABLED,
  VACP_ERROR_CODES.STALE_SNAPSHOT,
  VACP_ERROR_CODES.INVALID_PARAMS,
  VACP_ERROR_CODES.UNKNOWN_DATA_HANDLE,
  VACP_ERROR_CODES.CONFIRMATION_REQUIRED,
]);

/**
 * Creates a structured, JSON-serializable VACP protocol error object.
 *
 * @param {string} code - One of VACP_ERROR_CODES
 * @param {string} [message] - Human- and agent-readable explanation
 * @param {object} [details] - Structured self-correction metadata (e.g., expectedSnapshotId, validationErrors)
 * @returns {{ code: string, message: string, details: object, recoverable: boolean, timestamp: string }}
 */
function createVacpError(code, message, details = {}) {
  const normalizedCode = Object.prototype.hasOwnProperty.call(VACP_ERROR_CODES, code)
    ? VACP_ERROR_CODES[code]
    : String(code || VACP_ERROR_CODES.INVALID_PARAMS);

  let normalizedDetails = {};
  if (details !== null && details !== undefined) {
    if (typeof details === 'object' && !Array.isArray(details)) {
      normalizedDetails = { ...details };
    } else {
      normalizedDetails = { value: details };
    }
  }

  return {
    code: normalizedCode,
    message: message ? String(message) : (DEFAULT_ERROR_MESSAGES[normalizedCode] || 'VACP protocol error'),
    details: normalizedDetails,
    recoverable: RECOVERABLE_ERROR_CODES.has(normalizedCode),
    timestamp: new Date().toISOString(),
  };
}

/**
 * Checks whether a value looks like a structured VACP error payload.
 *
 * @param {*} value
 * @returns {boolean}
 */
function isVacpError(value) {
  return Boolean(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      typeof value.code === 'string' &&
      value.code.length > 0 &&
      typeof value.message === 'string'
  );
}

module.exports = {
  VACP_ERROR_CODES,
  DEFAULT_ERROR_MESSAGES,
  RECOVERABLE_ERROR_CODES,
  createVacpError,
  isVacpError,
};
