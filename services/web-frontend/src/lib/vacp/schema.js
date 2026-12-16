/**
 * VACP (Visual Analytics Context Protocol) Frontend Contract & Query Helpers
 * Modeled on ETH-IVIA-Lab/VACP with healthcare-specific safety & PII boundaries.
 */

export const VACP_PROTOCOL_VERSION = '1.0.0';

export const VACP_ENTITY_KINDS = [
  'portal',
  'view',
  'chart',
  'table',
  'control',
  'form',
];

export const VACP_EDGE_RELATIONS = [
  'contains',
  'filters',
  'triggers',
  'validates',
];

export const VACP_RISK_TIERS = ['read', 'write', 'clinical-sign'];

export const VACP_ERROR_CODES = {
  UNKNOWN_ACTION: 'UNKNOWN_ACTION',
  ACTION_DISABLED: 'ACTION_DISABLED',
  STALE_SNAPSHOT: 'STALE_SNAPSHOT',
  INVALID_PARAMS: 'INVALID_PARAMS',
  FORBIDDEN_ROLE: 'FORBIDDEN_ROLE',
  CLINICAL_SIGN_BLOCKED: 'CLINICAL_SIGN_BLOCKED',
  CONFIRMATION_REQUIRED: 'CONFIRMATION_REQUIRED',
  UNKNOWN_DATA_HANDLE: 'UNKNOWN_DATA_HANDLE',
  ROLLBACK_UNAVAILABLE: 'ROLLBACK_UNAVAILABLE',
  EXECUTION_ERROR: 'EXECUTION_ERROR',
};

export function validateParametersAgainstSchema(params = {}, schema = null) {
  if (!schema || typeof schema !== 'object') {
    return { valid: true, errors: [] };
  }

  const input = params && typeof params === 'object' ? params : {};
  const errors = [];
  const required = Array.isArray(schema.required) ? schema.required : [];
  const props = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};

  for (const reqKey of required) {
    const val = input[reqKey];
    if (val === undefined || val === null || val === '') {
      errors.push(`Missing required parameter "${reqKey}"`);
    }
  }

  for (const [key, propSchema] of Object.entries(props)) {
    const val = input[key];
    if (val === undefined || val === null) continue;

    if (propSchema.type === 'string' && typeof val !== 'string') {
      errors.push(`Parameter "${key}" must be a string`);
    } else if (propSchema.type === 'number' && (typeof val !== 'number' || Number.isNaN(val))) {
      errors.push(`Parameter "${key}" must be a number`);
    } else if (propSchema.type === 'boolean' && typeof val !== 'boolean') {
      errors.push(`Parameter "${key}" must be a boolean`);
    } else if (propSchema.type === 'array' && !Array.isArray(val)) {
      errors.push(`Parameter "${key}" must be an array`);
    } else if (propSchema.type === 'object' && (typeof val !== 'object' || Array.isArray(val))) {
      errors.push(`Parameter "${key}" must be an object`);
    }

    if (Array.isArray(propSchema.enum) && !propSchema.enum.includes(val)) {
      errors.push(`Parameter "${key}" must be one of: ${propSchema.enum.join(', ')}`);
    }
  }

  return { valid: errors.length === 0, errors };
}

function diffBuckets(prevObj = {}, nextObj = {}) {
  const changed = {};
  const removed = [];

  for (const [k, nextVal] of Object.entries(nextObj)) {
    if (JSON.stringify(prevObj[k]) !== JSON.stringify(nextVal)) {
      changed[k] = nextVal;
    }
  }
  for (const k of Object.keys(prevObj)) {
    if (!(k in nextObj)) {
      removed.push(k);
    }
  }
  return { changed, removed };
}

export function computeSnapshotDiff(prevSnapshot, nextSnapshot) {
  if (!prevSnapshot || !nextSnapshot) {
    return {
      changedSelections: nextSnapshot?.selections || {},
      changedParams: nextSnapshot?.params || {},
      changedMetrics: nextSnapshot?.summaryMetrics || {},
      removedRefs: [],
    };
  }

  const sel = diffBuckets(prevSnapshot.selections, nextSnapshot.selections);
  const par = diffBuckets(prevSnapshot.params, nextSnapshot.params);
  const met = diffBuckets(prevSnapshot.summaryMetrics, nextSnapshot.summaryMetrics);

  return {
    changedSelections: sel.changed,
    changedParams: par.changed,
    changedMetrics: met.changed,
    removedRefs: [...sel.removed, ...par.removed, ...met.removed],
  };
}

/**
 * Execute a bounded, deterministic client-side structured query (filters, groupBy, aggregations, sort, limit <= 50).
 * Used as fallback or for live client-side view state handles so LLMs never do raw array math.
 */
export function executeClientDataQuery(rows = [], query = {}, schema = {}) {
  const safeRows = Array.isArray(rows) ? rows : [];
  const filters = query?.filters && typeof query.filters === 'object' ? query.filters : {};
  const limit = Math.min(50, Math.max(1, Number(query?.limit) || 25));

  const filtered = safeRows.filter((row) => {
    if (!row || typeof row !== 'object') return false;
    for (const [field, expected] of Object.entries(filters)) {
      const actual = row[field];
      if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
        if (expected.$eq !== undefined && actual !== expected.$eq) return false;
        if (expected.$ne !== undefined && actual === expected.$ne) return false;
        if (expected.$gt !== undefined && !(Number(actual) > Number(expected.$gt))) return false;
        if (expected.$gte !== undefined && !(Number(actual) >= Number(expected.$gte))) return false;
        if (expected.$lt !== undefined && !(Number(actual) < Number(expected.$lt))) return false;
        if (expected.$lte !== undefined && !(Number(actual) <= Number(expected.$lte))) return false;
        if (
          expected.$contains !== undefined &&
          !String(actual || '').toLowerCase().includes(String(expected.$contains).toLowerCase())
        ) {
          return false;
        }
      } else if (Array.isArray(expected)) {
        if (!expected.includes(actual)) return false;
      } else if (expected !== undefined && expected !== '') {
        if (String(actual ?? '').toLowerCase() !== String(expected).toLowerCase()) return false;
      }
    }
    return true;
  });

  const groupBy = Array.isArray(query?.groupBy)
    ? query.groupBy
    : query?.groupBy
    ? [query.groupBy]
    : [];
  const aggregations = Array.isArray(query?.aggregations) ? query.aggregations : [];

  let outputRows = filtered;

  if (groupBy.length > 0 || aggregations.length > 0) {
    const groups = new Map();
    for (const row of filtered) {
      const keyObj = {};
      for (const g of groupBy) {
        keyObj[g] = row[g] ?? 'unknown';
      }
      const keyStr = JSON.stringify(keyObj);
      if (!groups.has(keyStr)) {
        groups.set(keyStr, { keyObj, items: [] });
      }
      groups.get(keyStr).items.push(row);
    }

    outputRows = Array.from(groups.values()).map(({ keyObj, items }) => {
      const aggOut = { ...keyObj, count: items.length };
      for (const agg of aggregations) {
        const op = String(agg?.op || 'count').toLowerCase();
        const field = agg?.field;
        const as = agg?.as || `${op}_${field || 'rows'}`;
        if (op === 'count') {
          aggOut[as] = items.length;
        } else if (field) {
          const nums = items.map((r) => Number(r[field])).filter((n) => Number.isFinite(n));
          if (op === 'sum') aggOut[as] = nums.reduce((a, b) => a + b, 0);
          else if (op === 'avg') aggOut[as] = nums.length ? Number((nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(2)) : 0;
          else if (op === 'min') aggOut[as] = nums.length ? Math.min(...nums) : null;
          else if (op === 'max') aggOut[as] = nums.length ? Math.max(...nums) : null;
        }
      }
      return aggOut;
    });
  }

  if (query?.sort?.field) {
    const sortField = query.sort.field;
    const dir = String(query.sort.direction || 'asc').toLowerCase() === 'desc' ? -1 : 1;
    outputRows = [...outputRows].sort((a, b) => {
      const av = a[sortField];
      const bv = b[sortField];
      if (av === bv) return 0;
      if (av === undefined || av === null) return 1;
      if (bv === undefined || bv === null) return -1;
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
      return String(av).localeCompare(String(bv)) * dir;
    });
  }

  const cappedRows = outputRows.slice(0, limit);
  return {
    ok: true,
    dataHandleId: query?.dataHandleId || schema?.dataHandleId || 'client_ds',
    source: 'client-runtime',
    totalMatched: outputRows.length,
    returnedCount: cappedRows.length,
    truncated: outputRows.length > limit,
    rows: cappedRows,
  };
}

/**
 * Helper to query backend POST /api/vacp/inspect-data when available,
 * gracefully falling back to local bounded query execution if offline or unimplemented.
 */
export async function inspectBackendOrLocalData({
  backendBaseUrl,
  authFetch,
  query,
  localRows,
  schema,
}) {
  const doFetch = authFetch || fetch;
  try {
    const res = await doFetch(`${backendBaseUrl}/api/vacp/inspect-data`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...query,
        limit: Math.min(50, Math.max(1, Number(query?.limit) || 25)),
      }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data && (Array.isArray(data.rows) || data.ok)) {
        return {
          ok: true,
          source: 'backend-api',
          ...data,
        };
      }
    }
  } catch {
    // Fall back to deterministic local dataset slice
  }
  return executeClientDataQuery(localRows, query, schema);
}
