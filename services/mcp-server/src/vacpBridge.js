const crypto = require('crypto');
const { callBackend } = require('./httpClient');
const {
  getConfig,
  wrapUntrustedData,
  pseudonymizePatientRef,
  redactPiiText,
  generateIdempotencyKey,
} = require('./security');
const { validateParamsAgainstSchema } = require('../../../modules/vacp-contract');

const VACP_ERROR_CODES = {
  UNKNOWN_ACTION: 'UNKNOWN_ACTION',
  ACTION_DISABLED: 'ACTION_DISABLED',
  STALE_SNAPSHOT: 'STALE_SNAPSHOT',
  INVALID_PARAMS: 'INVALID_PARAMS',
  FORBIDDEN_ROLE: 'FORBIDDEN_ROLE',
  CLINICAL_SIGN_BLOCKED: 'CLINICAL_SIGN_BLOCKED',
};

const DATASET_SCHEMAS = {
  pharmacy_alerts_ds: {
    dataHandleId: 'pharmacy_alerts_ds',
    title: 'Regional Pharmacy Surge Alerts',
    allowedRoles: ['pharmacist', 'admin', 'doctor'],
    piiPolicy: 'No patient PII stored or returned',
    fields: [
      { name: 'alertId', type: 'string', filterable: true, groupable: false },
      { name: 'pincode', type: 'string', filterable: true, groupable: true },
      { name: 'condition', type: 'string', filterable: true, groupable: true },
      { name: 'severity', type: 'string', filterable: true, groupable: true },
      { name: 'status', type: 'string', filterable: true, groupable: true },
      { name: 'queryCount', type: 'number', filterable: true, aggregatable: ['sum', 'avg', 'min', 'max'] },
      { name: 'threshold', type: 'number', filterable: false, aggregatable: ['avg', 'min', 'max'] },
      { name: 'createdAt', type: 'datetime', filterable: true, sortable: true },
    ],
    allowedAggregations: ['count', 'sum', 'avg', 'min', 'max'],
    maxLimit: 50,
  },
  epidemiology_agg_ds: {
    dataHandleId: 'epidemiology_agg_ds',
    title: 'Anonymized Chat Epidemiology Aggregates',
    allowedRoles: ['pharmacist', 'admin'],
    piiPolicy: 'Strictly aggregated by (pincode, detectedCondition, detectedLanguage); raw queryText and userId excluded',
    fields: [
      { name: 'pincode', type: 'string', filterable: true, groupable: true },
      { name: 'detectedCondition', type: 'string', filterable: true, groupable: true },
      { name: 'detectedLanguage', type: 'string', filterable: true, groupable: true },
      { name: 'count', type: 'number', filterable: true, aggregatable: ['sum', 'avg', 'min', 'max'] },
      { name: 'lastSeenAt', type: 'datetime', filterable: false, sortable: true },
    ],
    allowedAggregations: ['count', 'sum', 'avg', 'min', 'max'],
    maxLimit: 50,
  },
  pharmacy_inventory_ds: {
    dataHandleId: 'pharmacy_inventory_ds',
    title: 'Pharmacy Store Inventory & Deficits',
    allowedRoles: ['pharmacist', 'admin'],
    piiPolicy: 'Scoped to authenticated pharmacist store (or specified store for admin)',
    fields: [
      { name: 'medicineName', type: 'string', filterable: true, groupable: true },
      { name: 'quantity', type: 'number', filterable: true, aggregatable: ['sum', 'avg', 'min', 'max'] },
      { name: 'minimumRequired', type: 'number', filterable: true, aggregatable: ['sum', 'avg'] },
      { name: 'batchNumber', type: 'string', filterable: true, groupable: false },
      { name: 'expiryDate', type: 'datetime', filterable: true, sortable: true },
      { name: 'isExpired', type: 'boolean', filterable: true, groupable: true },
      { name: 'deficitUrgency', type: 'string', filterable: true, groupable: true },
    ],
    allowedAggregations: ['count', 'sum', 'avg', 'min', 'max'],
    maxLimit: 50,
  },
  doctor_queue_ds: {
    dataHandleId: 'doctor_queue_ds',
    title: 'Doctor Consultation Queue',
    allowedRoles: ['doctor', 'admin'],
    piiPolicy: 'Patient phone pseudonymized as patientRef in analytics summaries',
    fields: [
      { name: 'consultationId', type: 'string', filterable: true, groupable: false },
      { name: 'patientRef', type: 'string', filterable: false, groupable: false },
      { name: 'triageSeverity', type: 'string', filterable: true, groupable: true },
      { name: 'isSigned', type: 'boolean', filterable: true, groupable: true },
      { name: 'allergyCheckStatus', type: 'string', filterable: true, groupable: true },
      { name: 'datetime', type: 'datetime', filterable: true, sortable: true },
    ],
    allowedAggregations: ['count'],
    maxLimit: 50,
  },
  patient_ehr_ds: {
    dataHandleId: 'patient_ehr_ds',
    title: 'Scoped Patient EHR Summary',
    allowedRoles: ['patient', 'doctor', 'admin'],
    piiPolicy: 'Untrusted free-text wrapped in XML delimiters; phone pseudonymized in LLM summaries',
    fields: [
      { name: 'patientRef', type: 'string', filterable: false, groupable: false },
      { name: 'allergies', type: 'string', filterable: false, groupable: false },
      { name: 'bloodType', type: 'string', filterable: false, groupable: false },
      { name: 'visitsCount', type: 'number', filterable: false, aggregatable: ['count'] },
      { name: 'documentsCount', type: 'number', filterable: false, aggregatable: ['count'] },
    ],
    allowedAggregations: ['count'],
    maxLimit: 20,
  },
};

function buildHeadlessCapabilities({ route = '/pharmacy/alerts', role = 'guest', includeDisabled = false, vacpState = null } = {}) {
  const normRoute = String(route || '/').toLowerCase();
  const normRole = String(role || 'guest').toLowerCase();
  const isEmergencyActive = Boolean(
    vacpState?.summaryMetrics?.isEmergency || vacpState?.isEmergency
  );

  const nodes = [
    { id: 'alerts.portal', kind: 'portal', title: 'Pharmacy Surveillance Radar', route: '/pharmacy/alerts', roleScope: ['pharmacist', 'admin', 'doctor'] },
    { id: 'alerts.filter.pincode', kind: 'control', title: 'Pincode Filter', route: '/pharmacy/alerts', roleScope: ['pharmacist', 'admin', 'doctor'], domAgentId: 'alerts.input.pincode' },
    { id: 'alerts.table.active', kind: 'table', title: 'Active Surge Alerts', route: '/pharmacy/alerts', roleScope: ['pharmacist', 'admin', 'doctor'], dataHandleId: 'pharmacy_alerts_ds' },
    { id: 'inventory.portal', kind: 'portal', title: 'Pharmacy Inventory', route: '/pharmacy/inventory', roleScope: ['pharmacist', 'admin'] },
    { id: 'inventory.table.stock', kind: 'table', title: 'Store Inventory Stock', route: '/pharmacy/inventory', roleScope: ['pharmacist', 'admin'], dataHandleId: 'pharmacy_inventory_ds' },
    { id: 'inventory.modal.restock', kind: 'form', title: 'Restock Modal', route: '/pharmacy/inventory', roleScope: ['pharmacist', 'admin'], domAgentId: 'inventory.btn.add-medicine' },
    { id: 'doctor.portal', kind: 'portal', title: 'Doctor Consultation Hub', route: '/doctor/queue', roleScope: ['doctor', 'admin'] },
    { id: 'doctor.table.queue', kind: 'table', title: 'Waiting Patient Queue', route: '/doctor/queue', roleScope: ['doctor', 'admin'], dataHandleId: 'doctor_queue_ds' },
    { id: 'doctor.table.rx-draft', kind: 'form', title: 'Prescription Draft Composer', route: '/doctor/queue', roleScope: ['doctor', 'admin'] },
    { id: 'doctor.btn.sign-rx', kind: 'control', title: 'Sign & Issue Prescription (PDF)', route: '/doctor/queue', roleScope: ['doctor', 'admin'], domAgentId: 'doctor.btn.sign-rx' },
    { id: 'patient.chat', kind: 'portal', title: 'Multilingual AI Triage Chat', route: '/patient/chat', roleScope: ['patient', 'doctor', 'guest', 'anon'] },
    { id: 'patient.consultation', kind: 'portal', title: 'Video Consultation Studio', route: '/patient/consultation', roleScope: ['patient', 'doctor', 'admin'] },
    { id: 'patient.records', kind: 'portal', title: 'Longitudinal EHR Records', route: '/patient/records', roleScope: ['patient', 'doctor', 'admin'], dataHandleId: 'patient_ehr_ds' },
  ];

  const edges = [
    { from: 'alerts.filter.pincode', to: 'alerts.table.active', relation: 'filters' },
    { from: 'alerts.table.active', to: 'inventory.table.stock', relation: 'triggers' },
    { from: 'doctor.table.queue', to: 'patient.records', relation: 'filters' },
    { from: 'doctor.table.rx-draft', to: 'doctor.btn.sign-rx', relation: 'validates' },
  ];

  const allActions = [
    {
      id: 'alerts.set_filters',
      targetRef: 'alerts.filter.pincode',
      title: 'Filter Surge Alerts',
      description: 'Fetch regional surge alerts filtered by pincode and status',
      risk: 'read',
      roleScope: ['pharmacist', 'admin', 'doctor'],
      requiresConfirmation: false,
      executableByAgent: true,
      idempotent: true,
      mappedTool: 'get_regional_surge_alerts',
      parametersSchema: {
        type: 'object',
        properties: {
          pincode: { type: 'string' },
          status: { type: 'string', enum: ['ACTIVE', 'ACKNOWLEDGED', 'RESOLVED', 'ALL'] },
        },
      },
    },
    {
      id: 'alerts.acknowledge',
      targetRef: 'alerts.table.active',
      title: 'Acknowledge Surge Alert',
      description: 'Transition an active alert to ACKNOWLEDGED',
      risk: 'write',
      roleScope: ['pharmacist', 'admin'],
      requiresConfirmation: true,
      executableByAgent: true,
      idempotent: true,
      mappedTool: 'update_surge_alert_status',
      parametersSchema: {
        type: 'object',
        required: ['alertId'],
        properties: {
          alertId: { type: 'string' },
          outcomeReason: { type: 'string', enum: ['CONFIRMED_SHORTAGE', 'RESTOCKED', 'ALREADY_SUFFICIENT', 'FALSE_ALARM'] },
        },
      },
    },
    {
      id: 'alerts.resolve',
      targetRef: 'alerts.table.active',
      title: 'Resolve Surge Alert',
      description: 'Transition an alert to RESOLVED with optional outcome reason',
      risk: 'write',
      roleScope: ['pharmacist', 'admin'],
      requiresConfirmation: true,
      executableByAgent: true,
      idempotent: true,
      mappedTool: 'update_surge_alert_status',
      parametersSchema: {
        type: 'object',
        required: ['alertId'],
        properties: {
          alertId: { type: 'string' },
          outcomeReason: { type: 'string', enum: ['CONFIRMED_SHORTAGE', 'RESTOCKED', 'ALREADY_SUFFICIENT', 'FALSE_ALARM'] },
        },
      },
    },
    {
      id: 'inventory.filter_deficits',
      targetRef: 'inventory.table.stock',
      title: 'Analyze Stock Deficits',
      description: 'Check pharmacy inventory deficits against active regional surges',
      risk: 'read',
      roleScope: ['pharmacist', 'admin'],
      requiresConfirmation: false,
      executableByAgent: true,
      idempotent: true,
      mappedTool: 'analyze_pharmacy_deficit',
      parametersSchema: {
        type: 'object',
        properties: {
          pharmacyEmail: { type: 'string' },
        },
      },
    },
    {
      id: 'inventory.commit_restock',
      targetRef: 'inventory.modal.restock',
      title: 'Commit Pharmacy Inventory Restock',
      description: 'Update or add pharmacy stock quantity (confirmation required)',
      risk: 'write',
      roleScope: ['pharmacist', 'admin'],
      requiresConfirmation: true,
      executableByAgent: true,
      idempotent: true,
      mappedTool: 'update_pharmacy_inventory',
      parametersSchema: {
        type: 'object',
        required: ['medicineName'],
        properties: {
          pharmacyEmail: { type: 'string' },
          medicineName: { type: 'string' },
          delta: { type: 'number' },
          quantity: { type: 'number' },
          minimumRequired: { type: 'number' },
        },
      },
    },
    {
      id: 'doctor.validate_rx',
      targetRef: 'doctor.table.rx-draft',
      title: 'Validate Prescription Safety',
      description: 'Run canonical Schedule X, Paracetamol hepatotoxicity, and allergy checks',
      risk: 'read',
      roleScope: ['doctor', 'patient', 'admin'],
      requiresConfirmation: false,
      executableByAgent: true,
      idempotent: true,
      mappedTool: 'validate_prescription_safety',
      parametersSchema: {
        type: 'object',
        required: ['prescription'],
        properties: {
          patientPhone: { type: 'string' },
          patientAllergies: { type: 'string' },
          prescription: { type: 'array' },
        },
      },
    },
    {
      id: 'doctor.save_draft',
      targetRef: 'doctor.table.rx-draft',
      title: 'Save Unsigned Consultation Draft',
      description: 'Save consultation draft with isSigned: false enforced',
      risk: 'write',
      roleScope: ['doctor', 'patient', 'admin'],
      requiresConfirmation: true,
      executableByAgent: true,
      idempotent: true,
      mappedTool: 'save_unsigned_consultation_draft',
      parametersSchema: {
        type: 'object',
        required: ['patientPhone', 'clinicalData'],
        properties: {
          patientPhone: { type: 'string' },
          clinicalData: { type: 'object' },
        },
      },
    },
    {
      id: 'doctor.sign_prescription',
      targetRef: 'doctor.btn.sign-rx',
      title: 'Sign & Issue Prescription (PDF)',
      description: 'Human physician-only signing action; never executable by AI agents',
      risk: 'clinical-sign',
      roleScope: ['doctor', 'admin'],
      requiresConfirmation: true,
      executableByAgent: false,
      disabledReason: 'CLINICAL_SIGN_BLOCKED: Only an attending physician may click Sign directly.',
      idempotent: false,
      parametersSchema: { type: 'object', properties: {} },
    },
    {
      id: 'chat.submit_triage',
      targetRef: 'patient.chat',
      title: 'Triage Patient Symptoms',
      description: 'Run multilingual symptom triage with deterministic emergency safety cards',
      risk: 'read',
      roleScope: ['patient', 'doctor', 'admin', 'guest', 'anon', 'unknown'],
      requiresConfirmation: false,
      executableByAgent: true,
      idempotent: false,
      mappedTool: 'triage_patient_symptoms',
      parametersSchema: {
        type: 'object',
        required: ['message'],
        properties: {
          message: { type: 'string' },
          pincode: { type: 'string' },
          language: { type: 'string' },
        },
      },
    },
    {
      id: 'consult.list_available_doctors',
      targetRef: 'patient.consultation',
      title: 'List Available Doctors',
      description: 'Check online doctor availability for video consultation',
      risk: 'read',
      roleScope: ['patient', 'doctor', 'admin', 'guest', 'anon', 'unknown'],
      requiresConfirmation: false,
      executableByAgent: true,
      idempotent: true,
      mappedTool: 'list_available_doctors',
      parametersSchema: {
        type: 'object',
        properties: {
          specialty: { type: 'string' },
          availableOnly: { type: 'boolean' },
        },
      },
    },
    {
      id: 'consult.create_room',
      targetRef: 'patient.consultation',
      title: 'Create Video Consultation Room',
      description: 'Create WebRTC consultation room and notify doctor',
      risk: 'write',
      roleScope: ['patient', 'doctor', 'admin'],
      requiresConfirmation: true,
      executableByAgent: true,
      idempotent: true,
      mappedTool: 'create_consultation_room',
      parametersSchema: {
        type: 'object',
        required: ['doctorEmail', 'patientPhone'],
        properties: {
          doctorEmail: { type: 'string' },
          patientPhone: { type: 'string' },
          patientName: { type: 'string' },
          complaint: { type: 'string' },
        },
      },
    },
  ];

  const actions = allActions
    .map((act) => {
      const roleAllowed =
        act.roleScope.includes(normRole) ||
        normRole === 'admin' ||
        (normRole === 'unknown' && act.roleScope.includes('guest'));
      const blockedByEmergency = isEmergencyActive && act.id === 'consult.create_room';
      const enabled = act.risk === 'clinical-sign' ? false : (roleAllowed && !blockedByEmergency);
      const disabledReason = blockedByEmergency
        ? 'Emergency triage active (isEmergency === true). Call 108 / 112 immediately instead of standard teleconsultation booking.'
        : (act.disabledReason || `Requires role: ${act.roleScope.join(', ')}`);
      return {
        ...act,
        enabled,
        ...(enabled ? {} : { disabledReason }),
      };
    })
    .filter((act) => includeDisabled || act.enabled || act.risk === 'clinical-sign');

  return {
    snapshotId: `snap-headless-${Date.now().toString(36)}`,
    mode: 'headless-fallback',
    route: normRoute,
    role: normRole,
    nodes,
    edges,
    actions,
  };
}

function issueVacpWriteNonce({ userId, actionId, params, idempotencyKey }) {
  const expiresAt = Date.now() + 5 * 60 * 1000;
  const payload = {
    nonceId: crypto.randomUUID(),
    userId: String(userId || 'anonymous'),
    actionId,
    params: params || {},
    idempotencyKey,
    expiresAt,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getConfig().AGENT_SIGNING_SECRET)
    .update(payloadB64)
    .digest('hex');
  return `${payloadB64}.${sig}`;
}

function applyStructuredFilterAndAggregate(rows = [], query = {}) {
  let result = Array.isArray(rows) ? [...rows] : [];

  if (query.filters && typeof query.filters === 'object') {
    for (const [field, expected] of Object.entries(query.filters)) {
      if (expected === undefined || expected === null || expected === '') continue;
      if (typeof expected === 'object' && !Array.isArray(expected)) {
        if (expected.$eq !== undefined) {
          result = result.filter((r) => String(r?.[field] ?? '') === String(expected.$eq));
        }
        if (expected.$gte !== undefined) {
          result = result.filter((r) => Number(r?.[field]) >= Number(expected.$gte));
        }
        if (expected.$lte !== undefined) {
          result = result.filter((r) => Number(r?.[field]) <= Number(expected.$lte));
        }
      } else {
        result = result.filter((r) => String(r?.[field] ?? '').toLowerCase() === String(expected).toLowerCase());
      }
    }
  }

  const groupBy = Array.isArray(query.groupBy) ? query.groupBy : [];
  const aggregations = Array.isArray(query.aggregations) ? query.aggregations : [];

  if (groupBy.length > 0 || aggregations.length > 0) {
    const groups = new Map();
    for (const row of result) {
      const keyObj = {};
      for (const g of groupBy) {
        keyObj[g] = row?.[g] ?? 'unknown';
      }
      const keyStr = JSON.stringify(keyObj);
      if (!groups.has(keyStr)) {
        groups.set(keyStr, { keyObj, items: [] });
      }
      groups.get(keyStr).items.push(row);
    }

    result = Array.from(groups.values()).map(({ keyObj, items }) => {
      const aggRow = { ...keyObj, count: items.length };
      for (const agg of aggregations) {
        const op = String(agg?.op || '').toLowerCase();
        const field = agg?.field;
        const as = agg?.as || `${op}_${field || 'rows'}`;
        if (op === 'count') {
          aggRow[as] = items.length;
        } else if (field) {
          const nums = items.map((i) => Number(i?.[field])).filter((n) => Number.isFinite(n));
          if (op === 'sum') aggRow[as] = nums.reduce((a, b) => a + b, 0);
          if (op === 'avg') aggRow[as] = nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : 0;
          if (op === 'min') aggRow[as] = nums.length ? Math.min(...nums) : null;
          if (op === 'max') aggRow[as] = nums.length ? Math.max(...nums) : null;
        }
      }
      return aggRow;
    });
  }

  if (query.sort && query.sort.field) {
    const dir = String(query.sort.order || 'desc').toLowerCase() === 'asc' ? 1 : -1;
    const f = query.sort.field;
    result.sort((a, b) => {
      const av = a?.[f];
      const bv = b?.[f];
      if (av === bv) return 0;
      return (av > bv ? 1 : -1) * dir;
    });
  }

  const limit = Math.min(50, Math.max(1, Number(query.limit || 25)));
  return result.slice(0, limit);
}

async function handleVacpCapabilities(args, ctx) {
  if (ctx.vacpCapabilities && typeof ctx.vacpCapabilities === 'object') {
    return {
      ok: true,
      source: 'live-session-context',
      ...ctx.vacpCapabilities,
    };
  }

  // Try backend STOMP/VACP capabilities endpoint if mounted
  const backendRes = await callBackend({
    baseUrl: ctx.backendUrl,
    method: 'GET',
    path: '/api/vacp/capabilities',
    query: {
      sessionId: args.sessionId,
      includeDisabled: args.includeDisabled,
    },
    token: ctx.token,
    toolName: 'vacp_capabilities',
    delegatedBy: ctx.auth?.subject || 'anonymous',
    requestId: ctx.requestId,
    timeoutMs: 3000,
  });

  if (backendRes.ok && backendRes.data) {
    return {
      ok: true,
      source: 'backend-vacp-rpc',
      ...backendRes.data,
    };
  }

  return {
    ok: true,
    ...buildHeadlessCapabilities({
      route: args.route || ctx.route || '/pharmacy/alerts',
      role: args.role || ctx.auth?.role || 'guest',
      includeDisabled: Boolean(args.includeDisabled),
      vacpState: ctx.vacpState || null,
    }),
  };
}

async function handleVacpState(args, ctx) {
  let snapshot = null;

  if (ctx.vacpState && typeof ctx.vacpState === 'object') {
    snapshot = { ...ctx.vacpState, source: 'live-session-context' };
  } else {
    const backendRes = await callBackend({
      baseUrl: ctx.backendUrl,
      method: 'GET',
      path: '/api/vacp/state',
      query: {
        sessionId: args.sessionId,
        sinceSnapshotId: args.sinceSnapshotId,
      },
      token: ctx.token,
      toolName: 'vacp_state',
      delegatedBy: ctx.auth?.subject || 'anonymous',
      requestId: ctx.requestId,
      timeoutMs: 3000,
    });

    if (backendRes.ok && backendRes.data) {
      snapshot = { ...backendRes.data, source: 'backend-vacp-rpc' };
    }
  }

  if (!snapshot) {
    const role = ctx.auth?.role || 'guest';
    const summaryMetrics = {};
    if (ctx.token && ['pharmacist', 'admin', 'doctor'].includes(role)) {
      const alertsRes = await callBackend({
        baseUrl: ctx.backendUrl,
        method: 'GET',
        path: '/api/pharmacy/alerts',
        query: { status: 'ACTIVE' },
        token: ctx.token,
        toolName: 'vacp_state',
        delegatedBy: ctx.auth?.subject || 'anonymous',
        requestId: ctx.requestId,
        timeoutMs: 4000,
      });
      if (alertsRes.ok) {
        summaryMetrics.activeAlertsCount = Array.isArray(alertsRes.data?.alerts) ? alertsRes.data.alerts.length : 0;
      }
    }

    snapshot = {
      snapshotId: `snap-headless-${Date.now().toString(36)}`,
      timestamp: new Date().toISOString(),
      source: 'headless-fallback',
      route: args.route || ctx.route || '/',
      role,
      selections: {},
      params: {},
      summaryMetrics,
    };
  }

  if (Array.isArray(args.refs) && args.refs.length > 0) {
    const refSet = new Set(args.refs);
    const filterObj = (obj) =>
      Object.fromEntries(Object.entries(obj || {}).filter(([k]) => refSet.has(k)));
    snapshot = {
      ...snapshot,
      selections: filterObj(snapshot.selections),
      params: filterObj(snapshot.params),
      summaryMetrics: filterObj(snapshot.summaryMetrics),
    };
  }

  if (args.sinceSnapshotId && args.sinceSnapshotId === snapshot.snapshotId) {
    return {
      ok: true,
      diff: true,
      unchanged: true,
      snapshotId: snapshot.snapshotId,
      selections: {},
      params: {},
    };
  }

  return { ok: true, ...snapshot };
}

async function handleVacpExecute(args, ctx, executeDomainToolFn) {
  const actionId = String(args.actionId || '').trim();
  const normAction = actionId.toLowerCase();

  // Hard clinical-sign boundary
  if (
    normAction.includes('sign_prescription') ||
    normAction.includes('sign-rx') ||
    normAction.includes('sign-and-issue') ||
    normAction === 'doctor.sign_prescription'
  ) {
    return {
      ok: false,
      status: 'blocked_clinical_sign',
      error: {
        code: VACP_ERROR_CODES.CLINICAL_SIGN_BLOCKED,
        message: 'Clinical signing boundary: AI agents can never sign prescriptions. Physician direct click is required.',
      },
      spotlightTarget: {
        agentId: 'doctor.btn.sign-rx',
        risk: 'clinical-sign',
      },
    };
  }

  const caps = await handleVacpCapabilities(
    { sessionId: args.sessionId, includeDisabled: true, route: ctx.route, role: ctx.auth?.role },
    ctx
  );

  if (args.expectedSnapshotId && caps.snapshotId && args.expectedSnapshotId !== caps.snapshotId && !caps.snapshotId.startsWith('snap-headless-')) {
    return {
      ok: false,
      status: 'error',
      error: {
        code: VACP_ERROR_CODES.STALE_SNAPSHOT,
        message: `Snapshot mismatch: expected ${args.expectedSnapshotId}, current ${caps.snapshotId}. Refresh state and retry.`,
        currentSnapshotId: caps.snapshotId,
      },
    };
  }

  const action = (caps.actions || []).find((a) => a.id === actionId);
  if (!action) {
    return {
      ok: false,
      status: 'error',
      error: {
        code: VACP_ERROR_CODES.UNKNOWN_ACTION,
        message: `Unknown VACP actionId "${actionId}". Call vacp_capabilities to inspect available actions.`,
      },
    };
  }

  if (action.enabled === false) {
    const isRoleIssue = String(action.disabledReason || '').toLowerCase().includes('requires role');
    return {
      ok: false,
      status: 'error',
      error: {
        code: isRoleIssue ? VACP_ERROR_CODES.FORBIDDEN_ROLE : VACP_ERROR_CODES.ACTION_DISABLED,
        message: action.disabledReason || `Action "${actionId}" is currently disabled.`,
      },
    };
  }

  if (action.parametersSchema) {
    const paramValidation = validateParamsAgainstSchema(args.params || {}, action.parametersSchema);
    if (!paramValidation.ok) {
      const errMsgs = (paramValidation.errors || []).map((e) =>
        typeof e === 'string' ? e : e?.message || JSON.stringify(e)
      );
      return {
        ok: false,
        status: 'error',
        error: {
          code: VACP_ERROR_CODES.INVALID_PARAMS,
          message: `Invalid parameters for "${actionId}": ${errMsgs.join('; ')}`,
          issues: paramValidation.errors || [],
        },
      };
    }
  }

  const idempotencyKey = args.idempotencyKey || generateIdempotencyKey('vacp');
  if (action.risk === 'write' && !ctx.confirmedWrite) {
    const confirmationNonce = issueVacpWriteNonce({
      userId: ctx.auth?.subject || 'anonymous',
      actionId,
      params: args.params || {},
      idempotencyKey,
    });
    return {
      ok: true,
      status: 'confirmation_required',
      actionId,
      risk: 'write',
      params: args.params || {},
      idempotencyKey,
      confirmationNonce,
      message: `Human confirmation required before executing write action "${actionId}".`,
    };
  }

  // Route to mapped domain tool if available
  if (action.mappedTool && typeof executeDomainToolFn === 'function') {
    const toolParams = { ...(args.params || {}) };
    if (action.risk === 'write' && !toolParams.idempotencyKey) {
      toolParams.idempotencyKey = idempotencyKey;
    }
    const execRes = await executeDomainToolFn(action.mappedTool, toolParams, ctx);
    return {
      ok: execRes.ok,
      status: execRes.ok ? 'executed' : 'error',
      actionId,
      idempotencyKey,
      result: execRes.result,
      ...(execRes.error ? { error: { code: 'EXECUTION_FAILED', message: execRes.error } } : {}),
    };
  }

  // Otherwise forward to backend VACP RPC if mounted
  const rpcRes = await callBackend({
    baseUrl: ctx.backendUrl,
    method: 'POST',
    path: '/api/vacp/execute',
    body: {
      sessionId: args.sessionId,
      actionId,
      expectedSnapshotId: args.expectedSnapshotId,
      params: args.params || {},
      idempotencyKey,
    },
    token: ctx.token,
    toolName: 'vacp_execute',
    delegatedBy: ctx.auth?.subject || 'anonymous',
    requestId: ctx.requestId,
    idempotencyKey,
  });

  if (!rpcRes.ok) {
    return {
      ok: false,
      status: 'error',
      error: {
        code: 'BACKEND_RPC_ERROR',
        message: rpcRes.error,
      },
    };
  }

  return {
    ok: true,
    status: 'executed',
    actionId,
    idempotencyKey,
    result: rpcRes.data,
  };
}

async function handleVacpSchema(args, ctx) {
  const dataHandleId = String(args.dataHandleId || '').trim();
  const backendRes = await callBackend({
    baseUrl: ctx.backendUrl,
    method: 'GET',
    path: `/api/vacp/schema/${encodeURIComponent(dataHandleId)}`,
    token: ctx.token,
    toolName: 'vacp_schema',
    delegatedBy: ctx.auth?.subject || 'anonymous',
    requestId: ctx.requestId,
    timeoutMs: 3000,
  });

  if (backendRes.ok && backendRes.data) {
    return { ok: true, source: 'backend-vacp-api', ...backendRes.data };
  }
  if (backendRes.status === 401 || backendRes.status === 403) {
    return { ok: false, status: backendRes.status, error: backendRes.error };
  }

  const schema = DATASET_SCHEMAS[dataHandleId];
  if (!schema) {
    return {
      ok: false,
      error: `Unknown dataHandleId "${dataHandleId}". Available handles: ${Object.keys(DATASET_SCHEMAS).join(', ')}`,
    };
  }
  return { ok: true, source: 'mcp-schema-catalog', ...schema };
}

async function handleVacpInspectData(args, ctx) {
  const dataHandleId = String(args.dataHandleId || '').trim();
  const limit = Math.min(50, Math.max(1, Number(args.limit || 25)));

  // Prefer backend /api/vacp/inspect-data when mounted
  const backendRes = await callBackend({
    baseUrl: ctx.backendUrl,
    method: 'POST',
    path: '/api/vacp/inspect-data',
    body: {
      dataHandleId,
      filters: args.filters,
      groupBy: args.groupBy,
      aggregations: args.aggregations,
      sort: args.sort,
      limit,
    },
    token: ctx.token,
    toolName: 'vacp_inspect_data',
    delegatedBy: ctx.auth?.subject || 'anonymous',
    requestId: ctx.requestId,
    timeoutMs: 6000,
  });

  if (backendRes.ok && backendRes.data) {
    const rows = Array.isArray(backendRes.data.rows) ? backendRes.data.rows : [];
    return {
      ok: true,
      source: 'backend-vacp-api',
      rowCount: rows.length,
      ...backendRes.data,
    };
  }

  // Forward RBAC 401/403 directly without masking
  if (backendRes.status === 401 || backendRes.status === 403) {
    return { ok: false, status: backendRes.status, error: backendRes.error };
  }

  // Fallback to RBAC-enforced REST endpoints when /api/vacp/inspect-data is not mounted (404)
  if (!ctx.auth) {
    return { ok: false, status: 401, error: 'Authentication required to inspect telehealth datasets' };
  }

  if (dataHandleId === 'pharmacy_alerts_ds') {
    const res = await callBackend({
      baseUrl: ctx.backendUrl,
      method: 'GET',
      path: '/api/pharmacy/alerts',
      query: { status: args.filters?.status || 'ALL', pincode: args.filters?.pincode },
      token: ctx.token,
      toolName: 'vacp_inspect_data',
      delegatedBy: ctx.auth.subject,
      requestId: ctx.requestId,
    });
    if (!res.ok) return { ok: false, status: res.status, error: res.error };
    const rows = applyStructuredFilterAndAggregate(res.data?.alerts || [], { ...args, limit });
    return { ok: true, source: 'rest-fallback', dataHandleId, rowCount: rows.length, rows };
  }

  if (dataHandleId === 'epidemiology_agg_ds') {
    const res = await callBackend({
      baseUrl: ctx.backendUrl,
      method: 'GET',
      path: '/api/chat/history',
      token: ctx.token,
      toolName: 'vacp_inspect_data',
      delegatedBy: ctx.auth.subject,
      requestId: ctx.requestId,
    });
    if (!res.ok) return { ok: false, status: res.status, error: res.error };
    const rows = applyStructuredFilterAndAggregate(res.data?.aggregates || [], { ...args, limit });
    return { ok: true, source: 'rest-fallback', dataHandleId, rowCount: rows.length, rows };
  }

  if (dataHandleId === 'pharmacy_inventory_ds') {
    const email = args.filters?.pharmacyEmail || ctx.auth.email;
    const res = await callBackend({
      baseUrl: ctx.backendUrl,
      method: 'GET',
      path: '/api/pharmacy/inventory',
      query: { email },
      token: ctx.token,
      toolName: 'vacp_inspect_data',
      delegatedBy: ctx.auth.subject,
      requestId: ctx.requestId,
    });
    if (!res.ok) return { ok: false, status: res.status, error: res.error };
    const now = Date.now();
    const enriched = (res.data?.inventory || []).map((item) => {
      const exp = item.expiryDate ? new Date(item.expiryDate).getTime() : null;
      const isExpired = Boolean(exp && !Number.isNaN(exp) && exp < now);
      const qty = Number(item.quantity || 0);
      const min = Number(item.minimumRequired || 20);
      return {
        ...item,
        isExpired,
        deficitUrgency: qty === 0 ? 'CRITICAL' : qty < min ? 'MODERATE' : 'SUFFICIENT',
      };
    });
    const rows = applyStructuredFilterAndAggregate(enriched, { ...args, limit });
    return { ok: true, source: 'rest-fallback', dataHandleId, rowCount: rows.length, rows };
  }

  if (dataHandleId === 'patient_ehr_ds') {
    const phone = args.filters?.patientPhone || ctx.auth.phone;
    if (!phone) {
      return { ok: false, status: 400, error: 'filters.patientPhone is required for patient_ehr_ds' };
    }
    const res = await callBackend({
      baseUrl: ctx.backendUrl,
      method: 'GET',
      path: `/api/consultation/records/${encodeURIComponent(phone)}`,
      token: ctx.token,
      toolName: 'vacp_inspect_data',
      delegatedBy: ctx.auth.subject,
      requestId: ctx.requestId,
    });
    if (!res.ok) return { ok: false, status: res.status, error: res.error };
    const p = res.data?.patient || {};
    const summaryRow = {
      patientRef: pseudonymizePatientRef(phone),
      allergies: wrapUntrustedData(redactPiiText(p.allergies || 'None recorded'), 'patient_allergies'),
      bloodType: p.bloodType || 'N/A',
      visitsCount: Number(res.data?.visitsCount || 0),
      documentsCount: Array.isArray(res.data?.documents) ? res.data.documents.length : 0,
    };
    return { ok: true, source: 'rest-fallback', dataHandleId, rowCount: 1, rows: [summaryRow] };
  }

  return {
    ok: false,
    status: 400,
    error: `Unsupported dataHandleId "${dataHandleId}"`,
  };
}

module.exports = {
  VACP_ERROR_CODES,
  DATASET_SCHEMAS,
  buildHeadlessCapabilities,
  handleVacpCapabilities,
  handleVacpState,
  handleVacpExecute,
  handleVacpSchema,
  handleVacpInspectData,
};
