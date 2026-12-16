/**
 * VACP Shared Protocol Contract — Dependency-Free JSON Schemas, Validators & State Diff
 * CommonJS source with ESM re-exports via schema.mjs.
 */

const VACP_NODE_KINDS = Object.freeze(['portal', 'view', 'chart', 'table', 'control', 'form']);
const VACP_EDGE_RELATIONS = Object.freeze(['contains', 'filters', 'triggers', 'validates']);
const VACP_RISK_LEVELS = Object.freeze(['read', 'write', 'clinical-sign']);
const VACP_EXECUTE_STATUSES = Object.freeze([
  'executed',
  'confirmation_required',
  'blocked_clinical_sign',
  'error',
]);
const VACP_AGGREGATION_OPS = Object.freeze(['count', 'sum', 'avg', 'min', 'max']);
const VACP_SORT_DIRECTIONS = Object.freeze(['asc', 'desc']);
const MAX_INSPECT_DATA_LIMIT = 50;
const DEFAULT_INSPECT_DATA_LIMIT = 25;

// ---------------------------------------------------------------------------
// JSON Schemas (Draft-07 compatible for MCP tools & LLM structured output)
// ---------------------------------------------------------------------------

const CapabilityGraphSchema = Object.freeze({
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: 'CapabilityGraph',
  type: 'object',
  required: ['nodes', 'edges'],
  additionalProperties: false,
  properties: {
    nodes: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'kind', 'title'],
        properties: {
          id: { type: 'string', minLength: 1 },
          kind: { type: 'string', enum: VACP_NODE_KINDS },
          title: { type: 'string', minLength: 1 },
          description: { type: 'string' },
          route: { type: 'string' },
          roleScope: {
            anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
          },
          dataHandleId: { type: 'string' },
          domAgentId: { type: 'string' },
        },
      },
    },
    edges: {
      type: 'array',
      items: {
        type: 'object',
        required: ['from', 'to', 'relation'],
        properties: {
          from: { type: 'string', minLength: 1 },
          to: { type: 'string', minLength: 1 },
          relation: { type: 'string', enum: VACP_EDGE_RELATIONS },
        },
      },
    },
  },
});

const StateSnapshotSchema = Object.freeze({
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: 'StateSnapshot',
  type: 'object',
  required: ['snapshotId', 'version', 'timestamp', 'route', 'role', 'selections', 'params', 'summaryMetrics'],
  additionalProperties: false,
  properties: {
    snapshotId: { type: 'string', minLength: 1 },
    version: { type: 'integer', minimum: 0 },
    timestamp: { type: 'string', minLength: 1 },
    route: { type: 'string' },
    role: { type: 'string' },
    selections: { type: 'object', additionalProperties: true },
    params: { type: 'object', additionalProperties: true },
    summaryMetrics: {
      type: 'object',
      additionalProperties: { anyOf: [{ type: 'number' }, { type: 'string' }, { type: 'boolean' }, { type: 'null' }] },
    },
  },
});

const ActionDescriptorSchema = Object.freeze({
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: 'ActionDescriptor',
  type: 'object',
  required: [
    'id',
    'targetRef',
    'title',
    'description',
    'risk',
    'executableByAgent',
    'parametersSchema',
    'enabled',
    'requiresConfirmation',
    'idempotent',
  ],
  additionalProperties: true,
  properties: {
    id: { type: 'string', minLength: 1 },
    targetRef: { type: 'string', minLength: 1 },
    title: { type: 'string', minLength: 1 },
    description: { type: 'string' },
    risk: { type: 'string', enum: VACP_RISK_LEVELS },
    executableByAgent: { type: 'boolean' },
    parametersSchema: { type: 'object', additionalProperties: true },
    enabled: { type: 'boolean' },
    disabledReason: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    requiresConfirmation: { type: 'boolean' },
    idempotent: { type: 'boolean' },
    roleScope: { type: 'array', items: { type: 'string' } },
  },
});

const ExecuteRequestSchema = Object.freeze({
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: 'ExecuteRequest',
  type: 'object',
  required: ['actionId'],
  additionalProperties: false,
  properties: {
    sessionId: { type: 'string' },
    actionId: { type: 'string', minLength: 1 },
    expectedSnapshotId: { type: 'string' },
    expectedVersion: { type: 'integer', minimum: 0 },
    params: { type: 'object', additionalProperties: true },
    idempotencyKey: { type: 'string' },
    confirmationNonce: { type: 'string' },
  },
});

const ExecuteResponseSchema = Object.freeze({
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: 'ExecuteResponse',
  type: 'object',
  required: ['ok', 'status'],
  additionalProperties: true,
  properties: {
    ok: { type: 'boolean' },
    status: { type: 'string', enum: VACP_EXECUTE_STATUSES },
    snapshotId: { type: 'string' },
    version: { type: 'integer', minimum: 0 },
    stateDiff: { type: 'object', additionalProperties: true },
    result: { additionalProperties: true },
    confirmationNonce: { type: 'string' },
    error: {
      type: 'object',
      required: ['code', 'message'],
      properties: {
        code: { type: 'string' },
        message: { type: 'string' },
        details: { type: 'object', additionalProperties: true },
        recoverable: { type: 'boolean' },
      },
    },
  },
});

const InspectDataQuerySchema = Object.freeze({
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: 'InspectDataQuery',
  type: 'object',
  required: ['dataHandleId'],
  additionalProperties: false,
  properties: {
    dataHandleId: { type: 'string', minLength: 1 },
    filters: { type: 'object', additionalProperties: true },
    groupBy: {
      anyOf: [
        { type: 'string', minLength: 1 },
        { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: 5 },
      ],
    },
    aggregations: {
      type: 'array',
      items: {
        type: 'object',
        required: ['op'],
        properties: {
          op: { type: 'string', enum: VACP_AGGREGATION_OPS },
          field: { type: 'string' },
          as: { type: 'string' },
        },
      },
    },
    sort: {
      anyOf: [
        {
          type: 'object',
          required: ['field'],
          properties: {
            field: { type: 'string', minLength: 1 },
            direction: { type: 'string', enum: VACP_SORT_DIRECTIONS },
          },
        },
        {
          type: 'array',
          items: {
            type: 'object',
            required: ['field'],
            properties: {
              field: { type: 'string', minLength: 1 },
              direction: { type: 'string', enum: VACP_SORT_DIRECTIONS },
            },
          },
        },
      ],
    },
    limit: { type: 'integer', minimum: 1, maximum: MAX_INSPECT_DATA_LIMIT, default: DEFAULT_INSPECT_DATA_LIMIT },
  },
});

const InspectDataResultSchema = Object.freeze({
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: 'InspectDataResult',
  type: 'object',
  required: ['ok', 'dataHandleId', 'totalMatched', 'rows', 'aggregates', 'schema'],
  additionalProperties: true,
  properties: {
    ok: { type: 'boolean' },
    dataHandleId: { type: 'string', minLength: 1 },
    totalMatched: { type: 'integer', minimum: 0 },
    rows: { type: 'array', maxItems: MAX_INSPECT_DATA_LIMIT, items: { type: 'object' } },
    aggregates: { anyOf: [{ type: 'array' }, { type: 'object' }, { type: 'null' }] },
    schema: { type: 'object', additionalProperties: true },
    truncated: { type: 'boolean' },
  },
});

const VACP_JSON_SCHEMAS = Object.freeze({
  CapabilityGraph: CapabilityGraphSchema,
  StateSnapshot: StateSnapshotSchema,
  ActionDescriptor: ActionDescriptorSchema,
  ExecuteRequest: ExecuteRequestSchema,
  ExecuteResponse: ExecuteResponseSchema,
  InspectDataQuery: InspectDataQuerySchema,
  InspectDataResult: InspectDataResultSchema,
});

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function isPlainObject(val) {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val) && !(val instanceof Date));
}

function isNonEmptyString(val) {
  return typeof val === 'string' && val.trim().length > 0;
}

function validationResult(value, errors) {
  if (errors.length > 0) {
    return { ok: false, value: null, errors };
  }
  return { ok: true, value, errors: [] };
}

function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (typeof a === 'object') {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (const k of keysA) {
      if (!Object.prototype.hasOwnProperty.call(b, k) || !deepEqual(a[k], b[k])) {
        return false;
      }
    }
    return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Dependency-free Validators
// ---------------------------------------------------------------------------

function validateCapabilityGraph(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return validationResult(null, [{ path: '$', message: 'CapabilityGraph must be an object' }]);
  }

  if (!Array.isArray(input.nodes)) {
    errors.push({ path: 'nodes', message: 'nodes must be an array' });
  }
  if (!Array.isArray(input.edges)) {
    errors.push({ path: 'edges', message: 'edges must be an array' });
  }
  if (errors.length > 0) return validationResult(null, errors);

  const normalizedNodes = [];
  const seenNodeIds = new Set();
  input.nodes.forEach((node, idx) => {
    const p = `nodes[${idx}]`;
    if (!isPlainObject(node)) {
      errors.push({ path: p, message: 'node must be an object' });
      return;
    }
    if (!isNonEmptyString(node.id)) {
      errors.push({ path: `${p}.id`, message: 'node.id must be a non-empty string' });
    } else if (seenNodeIds.has(node.id.trim())) {
      errors.push({ path: `${p}.id`, message: `Duplicate node id "${node.id}"` });
    } else {
      seenNodeIds.add(node.id.trim());
    }
    if (!VACP_NODE_KINDS.includes(node.kind)) {
      errors.push({ path: `${p}.kind`, message: `node.kind must be one of: ${VACP_NODE_KINDS.join(', ')}` });
    }
    if (!isNonEmptyString(node.title)) {
      errors.push({ path: `${p}.title`, message: 'node.title must be a non-empty string' });
    }
    if (node.description !== undefined && typeof node.description !== 'string') {
      errors.push({ path: `${p}.description`, message: 'node.description must be a string' });
    }
    if (node.route !== undefined && typeof node.route !== 'string') {
      errors.push({ path: `${p}.route`, message: 'node.route must be a string' });
    }
    if (node.roleScope !== undefined && typeof node.roleScope !== 'string' && !Array.isArray(node.roleScope)) {
      errors.push({ path: `${p}.roleScope`, message: 'node.roleScope must be a string or array of strings' });
    }
    if (node.dataHandleId !== undefined && node.dataHandleId !== null && typeof node.dataHandleId !== 'string') {
      errors.push({ path: `${p}.dataHandleId`, message: 'node.dataHandleId must be a string' });
    }
    if (node.domAgentId !== undefined && node.domAgentId !== null && typeof node.domAgentId !== 'string') {
      errors.push({ path: `${p}.domAgentId`, message: 'node.domAgentId must be a string' });
    }

    normalizedNodes.push({
      id: typeof node.id === 'string' ? node.id.trim() : '',
      kind: node.kind,
      title: typeof node.title === 'string' ? node.title.trim() : '',
      description: node.description ?? '',
      route: node.route ?? '',
      roleScope: Array.isArray(node.roleScope)
        ? node.roleScope.map((r) => String(r))
        : typeof node.roleScope === 'string'
        ? [node.roleScope]
        : [],
      ...(node.dataHandleId ? { dataHandleId: node.dataHandleId } : {}),
      ...(node.domAgentId ? { domAgentId: node.domAgentId } : {}),
    });
  });

  const normalizedEdges = [];
  input.edges.forEach((edge, idx) => {
    const p = `edges[${idx}]`;
    if (!isPlainObject(edge)) {
      errors.push({ path: p, message: 'edge must be an object' });
      return;
    }
    if (!isNonEmptyString(edge.from)) {
      errors.push({ path: `${p}.from`, message: 'edge.from must be a non-empty string' });
    }
    if (!isNonEmptyString(edge.to)) {
      errors.push({ path: `${p}.to`, message: 'edge.to must be a non-empty string' });
    }
    if (!VACP_EDGE_RELATIONS.includes(edge.relation)) {
      errors.push({
        path: `${p}.relation`,
        message: `edge.relation must be one of: ${VACP_EDGE_RELATIONS.join(', ')}`,
      });
    }
    normalizedEdges.push({
      from: typeof edge.from === 'string' ? edge.from.trim() : '',
      to: typeof edge.to === 'string' ? edge.to.trim() : '',
      relation: edge.relation,
    });
  });

  return validationResult({ nodes: normalizedNodes, edges: normalizedEdges }, errors);
}

function validateStateSnapshot(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return validationResult(null, [{ path: '$', message: 'StateSnapshot must be an object' }]);
  }

  if (!isNonEmptyString(input.snapshotId)) {
    errors.push({ path: 'snapshotId', message: 'snapshotId must be a non-empty string' });
  }
  if (!Number.isInteger(input.version) || input.version < 0) {
    errors.push({ path: 'version', message: 'version must be a non-negative integer' });
  }

  let normalizedTimestamp;
  if (input.timestamp === undefined) {
    normalizedTimestamp = new Date().toISOString();
  } else if (typeof input.timestamp === 'string' && !Number.isNaN(Date.parse(input.timestamp))) {
    normalizedTimestamp = input.timestamp;
  } else if (typeof input.timestamp === 'number' && Number.isFinite(input.timestamp)) {
    normalizedTimestamp = new Date(input.timestamp).toISOString();
  } else {
    errors.push({ path: 'timestamp', message: 'timestamp must be a valid ISO date string or epoch ms' });
  }

  if (typeof input.route !== 'string') {
    errors.push({ path: 'route', message: 'route must be a string' });
  }
  if (typeof input.role !== 'string') {
    errors.push({ path: 'role', message: 'role must be a string' });
  }

  const selections = input.selections === undefined ? {} : input.selections;
  if (!isPlainObject(selections)) {
    errors.push({ path: 'selections', message: 'selections must be a plain object' });
  }

  const params = input.params === undefined ? {} : input.params;
  if (!isPlainObject(params)) {
    errors.push({ path: 'params', message: 'params must be a plain object' });
  }

  const summaryMetrics = input.summaryMetrics === undefined ? {} : input.summaryMetrics;
  if (!isPlainObject(summaryMetrics)) {
    errors.push({ path: 'summaryMetrics', message: 'summaryMetrics must be a plain object' });
  }

  return validationResult(
    {
      snapshotId: typeof input.snapshotId === 'string' ? input.snapshotId.trim() : '',
      version: input.version,
      timestamp: normalizedTimestamp,
      route: typeof input.route === 'string' ? input.route : '',
      role: typeof input.role === 'string' ? input.role : '',
      selections: isPlainObject(selections) ? { ...selections } : {},
      params: isPlainObject(params) ? { ...params } : {},
      summaryMetrics: isPlainObject(summaryMetrics) ? { ...summaryMetrics } : {},
    },
    errors
  );
}

function validateActionDescriptor(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return validationResult(null, [{ path: '$', message: 'ActionDescriptor must be an object' }]);
  }

  if (!isNonEmptyString(input.id)) {
    errors.push({ path: 'id', message: 'id must be a non-empty string' });
  }
  if (!isNonEmptyString(input.targetRef)) {
    errors.push({ path: 'targetRef', message: 'targetRef must be a non-empty string' });
  }
  if (!isNonEmptyString(input.title)) {
    errors.push({ path: 'title', message: 'title must be a non-empty string' });
  }
  if (input.description !== undefined && typeof input.description !== 'string') {
    errors.push({ path: 'description', message: 'description must be a string' });
  }
  if (!VACP_RISK_LEVELS.includes(input.risk)) {
    errors.push({ path: 'risk', message: `risk must be one of: ${VACP_RISK_LEVELS.join(', ')}` });
  }

  const executableByAgent =
    input.executableByAgent === undefined ? input.risk !== 'clinical-sign' : input.executableByAgent;
  if (typeof executableByAgent !== 'boolean') {
    errors.push({ path: 'executableByAgent', message: 'executableByAgent must be a boolean' });
  } else if (input.risk === 'clinical-sign' && executableByAgent === true) {
    errors.push({
      path: 'executableByAgent',
      message: 'Actions with risk="clinical-sign" must have executableByAgent=false',
    });
  }

  const parametersSchema =
    input.parametersSchema === undefined
      ? { type: 'object', properties: {} }
      : input.parametersSchema;
  if (!isPlainObject(parametersSchema)) {
    errors.push({ path: 'parametersSchema', message: 'parametersSchema must be a JSON Schema object' });
  }

  const enabled = input.enabled === undefined ? true : input.enabled;
  if (typeof enabled !== 'boolean') {
    errors.push({ path: 'enabled', message: 'enabled must be a boolean' });
  }

  if (
    input.disabledReason !== undefined &&
    input.disabledReason !== null &&
    typeof input.disabledReason !== 'string'
  ) {
    errors.push({ path: 'disabledReason', message: 'disabledReason must be a string or null' });
  }

  const requiresConfirmation =
    input.requiresConfirmation === undefined ? input.risk === 'write' : input.requiresConfirmation;
  if (typeof requiresConfirmation !== 'boolean') {
    errors.push({ path: 'requiresConfirmation', message: 'requiresConfirmation must be a boolean' });
  }

  const idempotent = input.idempotent === undefined ? input.risk === 'read' : input.idempotent;
  if (typeof idempotent !== 'boolean') {
    errors.push({ path: 'idempotent', message: 'idempotent must be a boolean' });
  }

  if (input.roleScope !== undefined && !Array.isArray(input.roleScope)) {
    errors.push({ path: 'roleScope', message: 'roleScope must be an array of role strings' });
  }

  return validationResult(
    {
      id: typeof input.id === 'string' ? input.id.trim() : '',
      targetRef: typeof input.targetRef === 'string' ? input.targetRef.trim() : '',
      title: typeof input.title === 'string' ? input.title.trim() : '',
      description: input.description ?? '',
      risk: input.risk,
      executableByAgent: Boolean(executableByAgent),
      parametersSchema: isPlainObject(parametersSchema) ? parametersSchema : { type: 'object', properties: {} },
      enabled: Boolean(enabled),
      disabledReason: input.disabledReason ?? null,
      requiresConfirmation: Boolean(requiresConfirmation),
      idempotent: Boolean(idempotent),
      ...(Array.isArray(input.roleScope) ? { roleScope: input.roleScope.map((r) => String(r)) } : {}),
    },
    errors
  );
}

function validateExecuteRequest(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return validationResult(null, [{ path: '$', message: 'ExecuteRequest must be an object' }]);
  }

  if (!isNonEmptyString(input.actionId)) {
    errors.push({ path: 'actionId', message: 'actionId must be a non-empty string' });
  }
  if (input.sessionId !== undefined && typeof input.sessionId !== 'string') {
    errors.push({ path: 'sessionId', message: 'sessionId must be a string' });
  }
  if (input.expectedSnapshotId !== undefined && typeof input.expectedSnapshotId !== 'string') {
    errors.push({ path: 'expectedSnapshotId', message: 'expectedSnapshotId must be a string' });
  }
  if (
    input.expectedVersion !== undefined &&
    (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 0)
  ) {
    errors.push({ path: 'expectedVersion', message: 'expectedVersion must be a non-negative integer' });
  }

  const params = input.params === undefined ? {} : input.params;
  if (!isPlainObject(params)) {
    errors.push({ path: 'params', message: 'params must be a plain object' });
  }

  if (input.idempotencyKey !== undefined && typeof input.idempotencyKey !== 'string') {
    errors.push({ path: 'idempotencyKey', message: 'idempotencyKey must be a string' });
  }
  if (input.confirmationNonce !== undefined && typeof input.confirmationNonce !== 'string') {
    errors.push({ path: 'confirmationNonce', message: 'confirmationNonce must be a string' });
  }

  return validationResult(
    {
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId.trim() } : {}),
      actionId: typeof input.actionId === 'string' ? input.actionId.trim() : '',
      ...(input.expectedSnapshotId !== undefined ? { expectedSnapshotId: input.expectedSnapshotId.trim() } : {}),
      ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
      params: isPlainObject(params) ? { ...params } : {},
      ...(input.idempotencyKey !== undefined ? { idempotencyKey: input.idempotencyKey.trim() } : {}),
      ...(input.confirmationNonce !== undefined ? { confirmationNonce: input.confirmationNonce.trim() } : {}),
    },
    errors
  );
}

function validateExecuteResponse(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return validationResult(null, [{ path: '$', message: 'ExecuteResponse must be an object' }]);
  }

  if (typeof input.ok !== 'boolean') {
    errors.push({ path: 'ok', message: 'ok must be a boolean' });
  }
  if (!VACP_EXECUTE_STATUSES.includes(input.status)) {
    errors.push({
      path: 'status',
      message: `status must be one of: ${VACP_EXECUTE_STATUSES.join(', ')}`,
    });
  }
  if (
    (input.status === 'error' || input.status === 'blocked_clinical_sign') &&
    input.ok === true
  ) {
    errors.push({ path: 'ok', message: `ok must be false when status is "${input.status}"` });
  }
  if (input.stateDiff !== undefined && input.stateDiff !== null && !isPlainObject(input.stateDiff)) {
    errors.push({ path: 'stateDiff', message: 'stateDiff must be an object' });
  }
  if (input.error !== undefined && input.error !== null) {
    if (!isPlainObject(input.error) || !isNonEmptyString(input.error.code) || typeof input.error.message !== 'string') {
      errors.push({ path: 'error', message: 'error must be an object with non-empty code and string message' });
    }
  }

  return validationResult({ ...input }, errors);
}

const ALLOWED_FILTER_OPS = new Set(['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in', 'contains']);

function validateInspectDataQuery(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return validationResult(null, [{ path: '$', message: 'InspectDataQuery must be an object' }]);
  }

  if (!isNonEmptyString(input.dataHandleId)) {
    errors.push({ path: 'dataHandleId', message: 'dataHandleId must be a non-empty string' });
  }

  const rawFilters = input.filters === undefined ? {} : input.filters;
  const normalizedFilters = {};
  if (!isPlainObject(rawFilters)) {
    errors.push({ path: 'filters', message: 'filters must be a plain object' });
  } else {
    for (const [key, val] of Object.entries(rawFilters)) {
      if (key.startsWith('$') || key.includes('..')) {
        errors.push({ path: `filters.${key}`, message: `Unsafe filter key "${key}"` });
        continue;
      }
      if (isPlainObject(val)) {
        const opKeys = Object.keys(val);
        if (opKeys.length === 0) {
          errors.push({ path: `filters.${key}`, message: 'Filter operator object cannot be empty' });
          continue;
        }
        for (const opKey of opKeys) {
          if (!ALLOWED_FILTER_OPS.has(opKey)) {
            errors.push({
              path: `filters.${key}.${opKey}`,
              message: `Unsupported filter operator "${opKey}". Allowed: ${Array.from(ALLOWED_FILTER_OPS).join(', ')}`,
            });
          }
        }
      }
      normalizedFilters[key] = val;
    }
  }

  let normalizedGroupBy = [];
  if (input.groupBy !== undefined && input.groupBy !== null) {
    if (typeof input.groupBy === 'string') {
      if (!isNonEmptyString(input.groupBy)) {
        errors.push({ path: 'groupBy', message: 'groupBy string must be non-empty' });
      } else {
        normalizedGroupBy = [input.groupBy.trim()];
      }
    } else if (Array.isArray(input.groupBy)) {
      if (input.groupBy.length > 5) {
        errors.push({ path: 'groupBy', message: 'groupBy supports at most 5 fields' });
      }
      input.groupBy.forEach((g, idx) => {
        if (!isNonEmptyString(g)) {
          errors.push({ path: `groupBy[${idx}]`, message: 'groupBy entries must be non-empty strings' });
        } else {
          normalizedGroupBy.push(g.trim());
        }
      });
    } else {
      errors.push({ path: 'groupBy', message: 'groupBy must be a string or array of strings' });
    }
  }

  const normalizedAggregations = [];
  if (input.aggregations !== undefined && input.aggregations !== null) {
    if (Array.isArray(input.aggregations)) {
      input.aggregations.forEach((agg, idx) => {
        const p = `aggregations[${idx}]`;
        if (!isPlainObject(agg)) {
          errors.push({ path: p, message: 'aggregation entry must be an object' });
          return;
        }
        if (!VACP_AGGREGATION_OPS.includes(agg.op)) {
          errors.push({
            path: `${p}.op`,
            message: `aggregation op must be one of: ${VACP_AGGREGATION_OPS.join(', ')}`,
          });
        }
        if (agg.op !== 'count' && !isNonEmptyString(agg.field)) {
          errors.push({
            path: `${p}.field`,
            message: `aggregation op "${agg.op}" requires a non-empty field name`,
          });
        }
        if (agg.as !== undefined && !isNonEmptyString(agg.as)) {
          errors.push({ path: `${p}.as`, message: 'aggregation alias "as" must be a non-empty string' });
        }
        const defaultAs = agg.op === 'count' ? 'count' : `${agg.op}_${agg.field || 'value'}`;
        normalizedAggregations.push({
          op: agg.op,
          ...(isNonEmptyString(agg.field) ? { field: agg.field.trim() } : {}),
          as: isNonEmptyString(agg.as) ? agg.as.trim() : defaultAs,
        });
      });
    } else if (isPlainObject(input.aggregations)) {
      for (const [alias, spec] of Object.entries(input.aggregations)) {
        if (typeof spec === 'string' && VACP_AGGREGATION_OPS.includes(spec)) {
          if (spec !== 'count') {
            errors.push({ path: `aggregations.${alias}`, message: `Shorthand "${spec}" requires { op, field }` });
          } else {
            normalizedAggregations.push({ op: 'count', as: alias });
          }
        } else if (isPlainObject(spec)) {
          if (!VACP_AGGREGATION_OPS.includes(spec.op)) {
            errors.push({
              path: `aggregations.${alias}.op`,
              message: `aggregation op must be one of: ${VACP_AGGREGATION_OPS.join(', ')}`,
            });
          } else if (spec.op !== 'count' && !isNonEmptyString(spec.field)) {
            errors.push({
              path: `aggregations.${alias}.field`,
              message: `aggregation op "${spec.op}" requires a field`,
            });
          } else {
            normalizedAggregations.push({
              op: spec.op,
              ...(isNonEmptyString(spec.field) ? { field: spec.field.trim() } : {}),
              as: alias,
            });
          }
        } else {
          errors.push({ path: `aggregations.${alias}`, message: 'Invalid aggregation specification' });
        }
      }
    } else {
      errors.push({ path: 'aggregations', message: 'aggregations must be an array or object' });
    }
  }

  const normalizedSort = [];
  if (input.sort !== undefined && input.sort !== null) {
    const normalizeSortItem = (item, p) => {
      if (!isPlainObject(item) || !isNonEmptyString(item.field)) {
        errors.push({ path: p, message: 'sort entry must have a non-empty field' });
        return;
      }
      const dir = item.direction === undefined ? 'asc' : String(item.direction).toLowerCase();
      if (!VACP_SORT_DIRECTIONS.includes(dir)) {
        errors.push({ path: `${p}.direction`, message: 'sort direction must be "asc" or "desc"' });
        return;
      }
      normalizedSort.push({ field: item.field.trim(), direction: dir });
    };

    if (Array.isArray(input.sort)) {
      input.sort.forEach((s, idx) => normalizeSortItem(s, `sort[${idx}]`));
    } else if (isPlainObject(input.sort)) {
      if ('field' in input.sort) {
        normalizeSortItem(input.sort, 'sort');
      } else {
        for (const [field, dirRaw] of Object.entries(input.sort)) {
          const dir = dirRaw === -1 || String(dirRaw).toLowerCase() === 'desc' ? 'desc' : 'asc';
          if (dirRaw !== 1 && dirRaw !== -1 && !VACP_SORT_DIRECTIONS.includes(String(dirRaw).toLowerCase())) {
            errors.push({ path: `sort.${field}`, message: 'sort direction must be "asc", "desc", 1, or -1' });
          } else {
            normalizedSort.push({ field, direction: dir });
          }
        }
      }
    } else {
      errors.push({ path: 'sort', message: 'sort must be an object or array of sort specs' });
    }
  }

  let limit = DEFAULT_INSPECT_DATA_LIMIT;
  if (input.limit !== undefined && input.limit !== null) {
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > MAX_INSPECT_DATA_LIMIT) {
      errors.push({
        path: 'limit',
        message: `limit must be an integer between 1 and ${MAX_INSPECT_DATA_LIMIT}`,
      });
    } else {
      limit = input.limit;
    }
  }

  return validationResult(
    {
      dataHandleId: typeof input.dataHandleId === 'string' ? input.dataHandleId.trim() : '',
      filters: normalizedFilters,
      groupBy: normalizedGroupBy,
      aggregations: normalizedAggregations,
      sort: normalizedSort,
      limit,
    },
    errors
  );
}

function validateInspectDataResult(input) {
  const errors = [];
  if (!isPlainObject(input)) {
    return validationResult(null, [{ path: '$', message: 'InspectDataResult must be an object' }]);
  }

  if (typeof input.ok !== 'boolean') {
    errors.push({ path: 'ok', message: 'ok must be a boolean' });
  }
  if (!isNonEmptyString(input.dataHandleId)) {
    errors.push({ path: 'dataHandleId', message: 'dataHandleId must be a non-empty string' });
  }
  if (!Number.isInteger(input.totalMatched) || input.totalMatched < 0) {
    errors.push({ path: 'totalMatched', message: 'totalMatched must be a non-negative integer' });
  }
  if (!Array.isArray(input.rows)) {
    errors.push({ path: 'rows', message: 'rows must be an array' });
  } else if (input.rows.length > MAX_INSPECT_DATA_LIMIT) {
    errors.push({
      path: 'rows',
      message: `rows length (${input.rows.length}) exceeds maximum cap of ${MAX_INSPECT_DATA_LIMIT}`,
    });
  }
  if (
    input.aggregates !== null &&
    input.aggregates !== undefined &&
    !Array.isArray(input.aggregates) &&
    !isPlainObject(input.aggregates)
  ) {
    errors.push({ path: 'aggregates', message: 'aggregates must be an array, object, or null' });
  }
  if (!isPlainObject(input.schema)) {
    errors.push({ path: 'schema', message: 'schema must be a plain object' });
  }

  return validationResult({ ...input }, errors);
}

/**
 * Lightweight dependency-free validator for ActionDescriptor.parametersSchema.
 */
function validateParamsAgainstSchema(params, parametersSchema) {
  const errors = [];
  const val = params === undefined ? {} : params;
  if (!isPlainObject(val)) {
    return validationResult(null, [{ path: 'params', message: 'params must be an object' }]);
  }

  if (!isPlainObject(parametersSchema)) {
    return validationResult(val, []);
  }

  const required = Array.isArray(parametersSchema.required) ? parametersSchema.required : [];
  for (const reqKey of required) {
    if (val[reqKey] === undefined || val[reqKey] === null || val[reqKey] === '') {
      errors.push({ path: `params.${reqKey}`, message: `Missing required parameter "${reqKey}"` });
    }
  }

  const props = isPlainObject(parametersSchema.properties) ? parametersSchema.properties : {};
  if (parametersSchema.additionalProperties === false) {
    for (const k of Object.keys(val)) {
      if (!Object.prototype.hasOwnProperty.call(props, k)) {
        errors.push({ path: `params.${k}`, message: `Unexpected parameter "${k}"` });
      }
    }
  }

  for (const [key, propSchema] of Object.entries(props)) {
    if (val[key] === undefined || !isPlainObject(propSchema)) continue;
    const v = val[key];

    if (propSchema.type === 'string' && typeof v !== 'string') {
      errors.push({ path: `params.${key}`, message: `Parameter "${key}" must be a string` });
    } else if (propSchema.type === 'number' && (typeof v !== 'number' || Number.isNaN(v))) {
      errors.push({ path: `params.${key}`, message: `Parameter "${key}" must be a number` });
    } else if (propSchema.type === 'integer' && !Number.isInteger(v)) {
      errors.push({ path: `params.${key}`, message: `Parameter "${key}" must be an integer` });
    } else if (propSchema.type === 'boolean' && typeof v !== 'boolean') {
      errors.push({ path: `params.${key}`, message: `Parameter "${key}" must be a boolean` });
    } else if (propSchema.type === 'array' && !Array.isArray(v)) {
      errors.push({ path: `params.${key}`, message: `Parameter "${key}" must be an array` });
    } else if (propSchema.type === 'object' && !isPlainObject(v)) {
      errors.push({ path: `params.${key}`, message: `Parameter "${key}" must be an object` });
    }

    if (Array.isArray(propSchema.enum) && !propSchema.enum.includes(v)) {
      errors.push({
        path: `params.${key}`,
        message: `Parameter "${key}" must be one of: ${propSchema.enum.join(', ')}`,
      });
    }
    if (typeof v === 'number') {
      if (propSchema.minimum !== undefined && v < propSchema.minimum) {
        errors.push({ path: `params.${key}`, message: `Parameter "${key}" must be >= ${propSchema.minimum}` });
      }
      if (propSchema.maximum !== undefined && v > propSchema.maximum) {
        errors.push({ path: `params.${key}`, message: `Parameter "${key}" must be <= ${propSchema.maximum}` });
      }
    }
    if (typeof v === 'string') {
      if (propSchema.minLength !== undefined && v.length < propSchema.minLength) {
        errors.push({
          path: `params.${key}`,
          message: `Parameter "${key}" must have length >= ${propSchema.minLength}`,
        });
      }
      if (propSchema.maxLength !== undefined && v.length > propSchema.maxLength) {
        errors.push({
          path: `params.${key}`,
          message: `Parameter "${key}" must have length <= ${propSchema.maxLength}`,
        });
      }
    }
  }

  return validationResult(val, errors);
}

// ---------------------------------------------------------------------------
// State Snapshot Diff Utility
// ---------------------------------------------------------------------------

function diffRecord(prevObj = {}, nextObj = {}) {
  const prev = isPlainObject(prevObj) ? prevObj : {};
  const next = isPlainObject(nextObj) ? nextObj : {};
  const added = {};
  const updated = {};
  const removed = [];

  for (const key of Object.keys(next)) {
    if (!Object.prototype.hasOwnProperty.call(prev, key)) {
      added[key] = next[key];
    } else if (!deepEqual(prev[key], next[key])) {
      updated[key] = { from: prev[key], to: next[key] };
    }
  }

  for (const key of Object.keys(prev)) {
    if (!Object.prototype.hasOwnProperty.call(next, key)) {
      removed.push(key);
    }
  }

  return {
    added,
    updated,
    removed,
    hasChanges: Object.keys(added).length > 0 || Object.keys(updated).length > 0 || removed.length > 0,
  };
}

/**
 * Computes a compact incremental diff between two VACP StateSnapshots.
 *
 * @param {object|null} prevSnapshot
 * @param {object} nextSnapshot
 * @returns {object}
 */
function computeStateDiff(prevSnapshot, nextSnapshot) {
  const prev = isPlainObject(prevSnapshot) ? prevSnapshot : null;
  const next = isPlainObject(nextSnapshot) ? nextSnapshot : {};

  const selectionsDiff = diffRecord(prev?.selections, next.selections);
  const paramsDiff = diffRecord(prev?.params, next.params);
  const summaryMetricsDiff = diffRecord(prev?.summaryMetrics, next.summaryMetrics);

  const routeChanged = prev ? prev.route !== next.route : Boolean(next.route);
  const roleChanged = prev ? prev.role !== next.role : Boolean(next.role);

  const changed =
    routeChanged ||
    roleChanged ||
    selectionsDiff.hasChanges ||
    paramsDiff.hasChanges ||
    summaryMetricsDiff.hasChanges;

  return {
    fromSnapshotId: prev?.snapshotId || null,
    toSnapshotId: next.snapshotId || null,
    fromVersion: prev?.version ?? null,
    toVersion: next.version ?? null,
    timestamp: next.timestamp || new Date().toISOString(),
    changed,
    routeChanged,
    roleChanged,
    ...(routeChanged ? { route: { from: prev?.route ?? null, to: next.route ?? null } } : {}),
    ...(roleChanged ? { role: { from: prev?.role ?? null, to: next.role ?? null } } : {}),
    selections: {
      added: selectionsDiff.added,
      updated: selectionsDiff.updated,
      removed: selectionsDiff.removed,
    },
    params: {
      added: paramsDiff.added,
      updated: paramsDiff.updated,
      removed: paramsDiff.removed,
    },
    summaryMetrics: {
      added: summaryMetricsDiff.added,
      updated: summaryMetricsDiff.updated,
      removed: summaryMetricsDiff.removed,
    },
  };
}

module.exports = {
  VACP_NODE_KINDS,
  VACP_EDGE_RELATIONS,
  VACP_RISK_LEVELS,
  VACP_EXECUTE_STATUSES,
  VACP_AGGREGATION_OPS,
  VACP_SORT_DIRECTIONS,
  MAX_INSPECT_DATA_LIMIT,
  DEFAULT_INSPECT_DATA_LIMIT,
  CapabilityGraphSchema,
  StateSnapshotSchema,
  ActionDescriptorSchema,
  ExecuteRequestSchema,
  ExecuteResponseSchema,
  InspectDataQuerySchema,
  InspectDataResultSchema,
  VACP_JSON_SCHEMAS,
  validateCapabilityGraph,
  validateStateSnapshot,
  validateActionDescriptor,
  validateExecuteRequest,
  validateExecuteResponse,
  validateInspectDataQuery,
  validateInspectDataResult,
  validateParamsAgainstSchema,
  computeStateDiff,
};
