'use client';

import React, {
  createContext,
  useContext,
  useRef,
  useState,
  useEffect,
  useCallback,
  useMemo,
} from 'react';
import { usePathname } from 'next/navigation';
import { Client } from '@stomp/stompjs';
import { useAuth } from '@/lib/auth-context';
import { WEBSOCKET_URL } from '@/lib/runtime-config';
import {
  VACP_PROTOCOL_VERSION,
  VACP_ERROR_CODES,
  validateParametersAgainstSchema,
  computeSnapshotDiff,
} from '@/lib/vacp/schema';

const MAX_PROVENANCE_HISTORY = 25;
const VacpContext = createContext(null);

function deepClone(val) {
  if (val === undefined) return undefined;
  try {
    return JSON.parse(JSON.stringify(val));
  } catch {
    return val;
  }
}

function inferStateBucket(refId, value, explicitBucket) {
  if (explicitBucket === 'selections' || explicitBucket === 'params' || explicitBucket === 'summaryMetrics') {
    return explicitBucket;
  }
  const key = String(refId || '').toLowerCase();
  if (
    key.includes('count') ||
    key.includes('metric') ||
    key.includes('has') ||
    key.includes('blocked') ||
    key.includes('signed') ||
    key.includes('emergency') ||
    key.includes('active') ||
    typeof value === 'number'
  ) {
    return 'summaryMetrics';
  }
  if (key.includes('selected') || key.includes('selection')) {
    return 'selections';
  }
  return 'params';
}

function makeSnapshot(version, route, role, selections, params, summaryMetrics) {
  return {
    snapshotId: `snap-${version}`,
    version,
    timestamp: new Date().toISOString(),
    route,
    role,
    selections: deepClone(selections) || {},
    params: deepClone(params) || {},
    summaryMetrics: deepClone(summaryMetrics) || {},
  };
}

export function VacpProvider({ children }) {
  const pathname = usePathname() || '/';
  const { user, token } = useAuth();
  const role = user?.role || 'guest';

  const graphRef = useRef({
    nodes: new Map(),
    edges: new Map(),
  });

  const stateRef = useRef(makeSnapshot(1, pathname, role, {}, {}, {}));
  const actionsRef = useRef(new Map());
  const dataHandlesRef = useRef(new Map());
  const historyRef = useRef([
    { ...deepClone(stateRef.current), reason: 'init' },
  ]);
  const rollbackHandlersRef = useRef(new Map());
  const executedIdempotencyRef = useRef(new Map());

  const [runtimeVersion, setRuntimeVersion] = useState(1);

  const notifyChange = useCallback(() => {
    setRuntimeVersion((v) => v + 1);
  }, []);

  const pushHistory = useCallback((snapshot, reason = 'state_change') => {
    const entry = {
      ...deepClone(snapshot),
      reason,
    };
    const next = [...historyRef.current, entry];
    if (next.length > MAX_PROVENANCE_HISTORY) {
      next.splice(0, next.length - MAX_PROVENANCE_HISTORY);
    }
    historyRef.current = next;
  }, []);

  // Keep route & role synchronized in stateRef without resetting mounted state unnecessarily
  useEffect(() => {
    const curr = stateRef.current;
    if (curr.route !== pathname || curr.role !== role) {
      const nextVersion = curr.version + 1;
      const nextSnap = makeSnapshot(
        nextVersion,
        pathname,
        role,
        curr.selections,
        curr.params,
        curr.summaryMetrics
      );
      stateRef.current = nextSnap;
      pushHistory(nextSnap, `context:${pathname}`);
      notifyChange();
    }
  }, [pathname, role, pushHistory, notifyChange]);

  const emitSpotlight = useCallback((agentId, entityId = null, label = null, risk = 'read') => {
    if (typeof window === 'undefined' || !agentId) return;
    window.dispatchEvent(
      new CustomEvent('telehealth:vacp-spotlight', {
        detail: { agentId, entityId, label, risk },
      })
    );
  }, []);

  const registerEntity = useCallback(
    (entityDef) => {
      if (!entityDef?.id) return () => {};
      const node = {
        id: entityDef.id,
        kind: entityDef.kind || 'view',
        title: entityDef.title || entityDef.id,
        description: entityDef.description || '',
        route: entityDef.route || pathname,
        roleScope: entityDef.roleScope || null,
        dataHandleId: entityDef.dataHandleId || null,
        domAgentId: entityDef.domAgentId || null,
      };
      graphRef.current.nodes.set(node.id, node);

      const registeredEdgeKeys = [];
      const edges = Array.isArray(entityDef.edges) ? entityDef.edges : [];
      for (const edge of edges) {
        if (!edge?.to) continue;
        const from = edge.from || node.id;
        const relation = edge.relation || 'filters';
        const edgeKey = `${from}::${relation}::${edge.to}`;
        graphRef.current.edges.set(edgeKey, { from, to: edge.to, relation });
        registeredEdgeKeys.push(edgeKey);
      }

      notifyChange();

      return () => {
        if (graphRef.current.nodes.get(node.id) === node) {
          graphRef.current.nodes.delete(node.id);
        }
        for (const k of registeredEdgeKeys) {
          graphRef.current.edges.delete(k);
        }
        notifyChange();
      };
    },
    [pathname, notifyChange]
  );

  const setStateValue = useCallback(
    (refId, value, options = {}) => {
      if (!refId) return;
      const bucket = inferStateBucket(refId, value, options.bucket);
      const curr = stateRef.current;
      const prevVal = curr[bucket]?.[refId];

      if (JSON.stringify(prevVal) === JSON.stringify(value)) {
        return;
      }

      const nextVersion = curr.version + 1;
      const nextSelections = { ...curr.selections };
      const nextParams = { ...curr.params };
      const nextMetrics = { ...curr.summaryMetrics };

      const cloned = deepClone(value);
      if (bucket === 'selections') nextSelections[refId] = cloned;
      else if (bucket === 'summaryMetrics') nextMetrics[refId] = cloned;
      else nextParams[refId] = cloned;

      const nextSnap = makeSnapshot(
        nextVersion,
        pathname,
        role,
        nextSelections,
        nextParams,
        nextMetrics
      );
      stateRef.current = nextSnap;
      pushHistory(nextSnap, `update:${refId}`);
      notifyChange();
    },
    [pathname, role, pushHistory, notifyChange]
  );

  const removeStateValue = useCallback(
    (refId, bucket) => {
      if (!refId) return;
      const curr = stateRef.current;
      const targetBucket = bucket || (
        refId in curr.selections
          ? 'selections'
          : refId in curr.summaryMetrics
          ? 'summaryMetrics'
          : 'params'
      );
      if (!(refId in (curr[targetBucket] || {}))) return;

      const nextVersion = curr.version + 1;
      const nextSelections = { ...curr.selections };
      const nextParams = { ...curr.params };
      const nextMetrics = { ...curr.summaryMetrics };
      if (targetBucket === 'selections') delete nextSelections[refId];
      else if (targetBucket === 'summaryMetrics') delete nextMetrics[refId];
      else delete nextParams[refId];

      const nextSnap = makeSnapshot(
        nextVersion,
        pathname,
        role,
        nextSelections,
        nextParams,
        nextMetrics
      );
      stateRef.current = nextSnap;
      pushHistory(nextSnap, `remove:${refId}`);
      notifyChange();
    },
    [pathname, role, pushHistory, notifyChange]
  );

  const registerAction = useCallback(
    (actionDef) => {
      if (!actionDef?.id) return () => {};
      const risk = actionDef.risk || 'read';
      const isClinicalSign = risk === 'clinical-sign';
      const targetNode = actionDef.targetRef ? graphRef.current.nodes.get(actionDef.targetRef) : null;

      const descriptor = {
        id: actionDef.id,
        targetRef: actionDef.targetRef || null,
        title: actionDef.title || actionDef.id,
        description: actionDef.description || '',
        risk,
        roleScope: actionDef.roleScope || null,
        parametersSchema: actionDef.parametersSchema || { type: 'object', properties: {} },
        enabled: actionDef.enabled !== undefined ? Boolean(actionDef.enabled) : true,
        disabledReason: actionDef.enabled === false ? actionDef.disabledReason || 'Disabled by current state' : null,
        requiresConfirmation: risk === 'write' || isClinicalSign,
        executableByAgent: isClinicalSign ? false : actionDef.executableByAgent !== false,
        idempotent: Boolean(actionDef.idempotent),
        domAgentId: actionDef.domAgentId || targetNode?.domAgentId || null,
        handlerRef: actionDef.handlerRef,
      };

      actionsRef.current.set(descriptor.id, descriptor);
      notifyChange();

      return () => {
        if (actionsRef.current.get(descriptor.id) === descriptor) {
          actionsRef.current.delete(descriptor.id);
          notifyChange();
        }
      };
    },
    [notifyChange]
  );

  const registerDataHandle = useCallback(
    (dataHandleId, { schema, queryFnRef }) => {
      if (!dataHandleId) return () => {};
      const entry = {
        dataHandleId,
        schema: schema || { fields: [], piiPolicy: 'no_pii' },
        queryFnRef,
      };
      dataHandlesRef.current.set(dataHandleId, entry);
      notifyChange();

      return () => {
        if (dataHandlesRef.current.get(dataHandleId) === entry) {
          dataHandlesRef.current.delete(dataHandleId);
          notifyChange();
        }
      };
    },
    [notifyChange]
  );

  const getCapabilities = useCallback((opts = {}) => {
    const includeDisabled = opts?.includeDisabled !== false;
    const snap = stateRef.current;
    const nodes = Array.from(graphRef.current.nodes.values());
    const edges = Array.from(graphRef.current.edges.values());
    const actions = Array.from(actionsRef.current.values())
      .filter((a) => includeDisabled || a.enabled)
      .map(({ handlerRef: _h, ...meta }) => ({
        ...meta,
        domAgentId:
          meta.domAgentId ||
          (meta.targetRef ? graphRef.current.nodes.get(meta.targetRef)?.domAgentId || null : null),
      }));
    const dataHandles = Array.from(dataHandlesRef.current.values()).map((d) => ({
      dataHandleId: d.dataHandleId,
      piiPolicy: d.schema?.piiPolicy || 'no_pii',
      description: d.schema?.description || '',
    }));

    return {
      protocolVersion: VACP_PROTOCOL_VERSION,
      snapshotId: snap.snapshotId,
      version: snap.version,
      route: snap.route,
      role: snap.role,
      nodes,
      edges,
      actions,
      dataHandles,
    };
  }, []);

  const getState = useCallback((opts = {}) => {
    const snap = stateRef.current;
    const refsFilter = Array.isArray(opts?.refs) && opts.refs.length > 0 ? new Set(opts.refs) : null;

    const filterObj = (obj = {}) => {
      if (!refsFilter) return deepClone(obj);
      const out = {};
      for (const [k, v] of Object.entries(obj)) {
        if (refsFilter.has(k)) out[k] = deepClone(v);
      }
      return out;
    };

    const filteredCurrent = {
      snapshotId: snap.snapshotId,
      version: snap.version,
      timestamp: snap.timestamp,
      route: snap.route,
      role: snap.role,
      selections: filterObj(snap.selections),
      params: filterObj(snap.params),
      summaryMetrics: filterObj(snap.summaryMetrics),
    };

    if (opts?.sinceSnapshotId) {
      if (opts.sinceSnapshotId === snap.snapshotId) {
        return {
          snapshotId: snap.snapshotId,
          version: snap.version,
          timestamp: snap.timestamp,
          route: snap.route,
          role: snap.role,
          sinceSnapshotId: opts.sinceSnapshotId,
          unchanged: true,
          diff: {
            changedSelections: {},
            changedParams: {},
            changedMetrics: {},
            removedRefs: [],
          },
        };
      }
      const prevSnap = historyRef.current.find((h) => h.snapshotId === opts.sinceSnapshotId);
      if (prevSnap) {
        const filteredPrev = {
          selections: filterObj(prevSnap.selections),
          params: filterObj(prevSnap.params),
          summaryMetrics: filterObj(prevSnap.summaryMetrics),
        };
        return {
          snapshotId: snap.snapshotId,
          version: snap.version,
          timestamp: snap.timestamp,
          route: snap.route,
          role: snap.role,
          sinceSnapshotId: opts.sinceSnapshotId,
          unchanged: false,
          diff: computeSnapshotDiff(filteredPrev, filteredCurrent),
        };
      }
      return {
        ...filteredCurrent,
        sinceSnapshotId: opts.sinceSnapshotId,
        diffFallback: true,
      };
    }

    return filteredCurrent;
  }, []);

  const getSchema = useCallback((dataHandleId) => {
    const entry = dataHandlesRef.current.get(dataHandleId);
    if (!entry) {
      return {
        ok: false,
        code: VACP_ERROR_CODES.UNKNOWN_DATA_HANDLE,
        error: `Unknown dataHandleId "${dataHandleId}"`,
      };
    }
    return {
      ok: true,
      dataHandleId,
      ...deepClone(entry.schema),
    };
  }, []);

  const inspectData = useCallback(async (query = {}) => {
    const dataHandleId = query?.dataHandleId;
    const entry = dataHandlesRef.current.get(dataHandleId);
    if (!entry) {
      return {
        ok: false,
        code: VACP_ERROR_CODES.UNKNOWN_DATA_HANDLE,
        error: `Unknown dataHandleId "${dataHandleId}"`,
      };
    }
    const fn = entry.queryFnRef?.current;
    if (typeof fn !== 'function') {
      return {
        ok: false,
        code: VACP_ERROR_CODES.EXECUTION_ERROR,
        error: `No query handler bound for "${dataHandleId}"`,
      };
    }
    try {
      const cappedQuery = {
        ...query,
        limit: Math.min(50, Math.max(1, Number(query?.limit) || 25)),
      };
      const result = await fn(cappedQuery);
      return result;
    } catch (err) {
      return {
        ok: false,
        code: VACP_ERROR_CODES.EXECUTION_ERROR,
        error: err?.message || 'Data inspection failed',
      };
    }
  }, []);

  const executeInteraction = useCallback(
    async (req = {}) => {
      const {
        actionId,
        expectedSnapshotId,
        params = {},
        idempotencyKey,
        confirmationNonce,
        _humanConfirmed,
      } = req || {};

      const currentSnap = deepClone(stateRef.current);
      const action = actionsRef.current.get(actionId);

      if (!action) {
        return {
          ok: false,
          status: 'error',
          code: VACP_ERROR_CODES.UNKNOWN_ACTION,
          error: `Unknown VACP action "${actionId}" on route ${currentSnap.route}`,
          snapshotId: currentSnap.snapshotId,
        };
      }

      if (expectedSnapshotId && expectedSnapshotId !== currentSnap.snapshotId) {
        return {
          ok: false,
          status: 'error',
          code: VACP_ERROR_CODES.STALE_SNAPSHOT,
          expectedSnapshotId,
          currentSnapshotId: currentSnap.snapshotId,
          error: `Snapshot mismatch: expected ${expectedSnapshotId}, current is ${currentSnap.snapshotId}. Refresh vacp_state before retrying.`,
          snapshotId: currentSnap.snapshotId,
        };
      }

      const resolvedDomId =
        action.domAgentId ||
        (action.targetRef ? graphRef.current.nodes.get(action.targetRef)?.domAgentId || null : null);

      // Hard clinical safety invariant: clinical-sign is NEVER executable by agents
      if (action.risk === 'clinical-sign' || action.executableByAgent === false) {
        if (resolvedDomId) {
          emitSpotlight(
            resolvedDomId,
            null,
            'Physician Review & Direct Click Required',
            'clinical-sign'
          );
        }
        return {
          ok: false,
          status: 'blocked_clinical_sign',
          code: VACP_ERROR_CODES.CLINICAL_SIGN_BLOCKED,
          actionId,
          targetRef: action.targetRef,
          domAgentId: resolvedDomId,
          error:
            'Clinical signing actions cannot be executed autonomously. Physician must review safety checks and click the control directly.',
          snapshotId: currentSnap.snapshotId,
        };
      }

      if (!action.enabled) {
        return {
          ok: false,
          status: 'error',
          code: VACP_ERROR_CODES.ACTION_DISABLED,
          actionId,
          disabledReason: action.disabledReason || 'Action is currently disabled',
          error: action.disabledReason || `Action "${actionId}" is disabled`,
          snapshotId: currentSnap.snapshotId,
        };
      }

      const validation = validateParametersAgainstSchema(params, action.parametersSchema);
      if (!validation.valid) {
        return {
          ok: false,
          status: 'error',
          code: VACP_ERROR_CODES.INVALID_PARAMS,
          errors: validation.errors,
          error: validation.errors.join('; '),
          snapshotId: currentSnap.snapshotId,
        };
      }

      if (idempotencyKey && executedIdempotencyRef.current.has(idempotencyKey)) {
        const cached = executedIdempotencyRef.current.get(idempotencyKey);
        return {
          ...deepClone(cached),
          idempotentReplay: true,
        };
      }

      if (action.risk === 'write' && !confirmationNonce && !_humanConfirmed) {
        if (resolvedDomId) {
          emitSpotlight(resolvedDomId, null, `Confirm: ${action.title}`, 'write');
        }
        return {
          ok: false,
          status: 'confirmation_required',
          code: VACP_ERROR_CODES.CONFIRMATION_REQUIRED,
          actionId,
          targetRef: action.targetRef,
          domAgentId: resolvedDomId,
          risk: action.risk,
          params,
          error: `Write action "${actionId}" requires confirmationNonce or human UI confirmation.`,
          snapshotId: currentSnap.snapshotId,
        };
      }

      const handler = action.handlerRef?.current;
      if (typeof handler !== 'function') {
        return {
          ok: false,
          status: 'error',
          code: VACP_ERROR_CODES.EXECUTION_ERROR,
          error: `No handler registered for "${actionId}"`,
          snapshotId: currentSnap.snapshotId,
        };
      }

      try {
        const result = await handler(params || {}, {
          confirmationNonce: confirmationNonce || null,
          idempotencyKey: idempotencyKey || null,
        });
        if (resolvedDomId) {
          emitSpotlight(resolvedDomId, null, `VACP: ${action.title}`, 'read');
        }
        const nextSnap = stateRef.current;
        const response = {
          ok: true,
          status: 'executed',
          actionId,
          result: result ?? { executed: true },
          stateDiff: computeSnapshotDiff(currentSnap, nextSnap),
          snapshotId: nextSnap.snapshotId,
        };
        if (idempotencyKey) {
          executedIdempotencyRef.current.set(idempotencyKey, deepClone(response));
        }
        return response;
      } catch (err) {
        return {
          ok: false,
          status: 'error',
          code: VACP_ERROR_CODES.EXECUTION_ERROR,
          error: err?.message || `Failed to execute "${actionId}"`,
          snapshotId: stateRef.current.snapshotId,
        };
      }
    },
    [emitSpotlight]
  );

  const rollbackToSnapshot = useCallback(
    (targetSnapshotId) => {
      const target = historyRef.current.find((h) => h.snapshotId === targetSnapshotId);
      if (!target) {
        return {
          ok: false,
          code: VACP_ERROR_CODES.ROLLBACK_UNAVAILABLE,
          error: `Snapshot "${targetSnapshotId}" is no longer in the provenance buffer.`,
        };
      }

      const curr = stateRef.current;
      const allTargetValues = {
        ...target.params,
        ...target.selections,
      };

      for (const [refId, rollbackFn] of rollbackHandlersRef.current.entries()) {
        if (typeof rollbackFn === 'function' && refId in allTargetValues) {
          try {
            rollbackFn(deepClone(allTargetValues[refId]));
          } catch {
            // Keep rollback resilient
          }
        }
      }

      const nextVersion = curr.version + 1;
      const restored = makeSnapshot(
        nextVersion,
        curr.route,
        curr.role,
        target.selections,
        target.params,
        target.summaryMetrics
      );
      stateRef.current = restored;
      pushHistory(restored, `rollback:${targetSnapshotId}`);
      notifyChange();

      return {
        ok: true,
        rolledBackTo: targetSnapshotId,
        snapshotId: restored.snapshotId,
        state: restored,
      };
    },
    [pushHistory, notifyChange]
  );

  const getHistory = useCallback(() => {
    return deepClone(historyRef.current);
  }, []);

  // Expose window.__VACP_RUNTIME__ bridge handle
  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.__VACP_RUNTIME__ = {
      protocolVersion: VACP_PROTOCOL_VERSION,
      getCapabilities,
      getState,
      executeInteraction,
      getSchema,
      inspectData,
      rollbackToSnapshot,
      getHistory,
    };
    return () => {
      if (window.__VACP_RUNTIME__) {
        delete window.__VACP_RUNTIME__;
      }
    };
  }, [
    getCapabilities,
    getState,
    executeInteraction,
    getSchema,
    inspectData,
    rollbackToSnapshot,
    getHistory,
  ]);

  // Optional STOMP RPC listener (/user/queue/vacp/rpc -> /app/vacp/rpc-response)
  useEffect(() => {
    const activeToken =
      token || (typeof window !== 'undefined' ? window.localStorage.getItem('token') : null);
    if (!activeToken || !WEBSOCKET_URL) return;

    let client = null;
    try {
      client = new Client({
        brokerURL: WEBSOCKET_URL,
        connectHeaders: {
          token: activeToken,
          role,
        },
        reconnectDelay: 10000,
        heartbeatIncoming: 15000,
        heartbeatOutgoing: 15000,
        onConnect: () => {
          client.subscribe('/user/queue/vacp/rpc', async (frame) => {
            let req = {};
            try {
              req = JSON.parse(frame.body || '{}');
            } catch {
              return;
            }
            const { requestId, method, params } = req;
            if (!requestId || !method) return;

            let payload = null;
            try {
              if (method === 'get_capabilities') payload = getCapabilities(params);
              else if (method === 'get_state') payload = getState(params);
              else if (method === 'execute_interaction') payload = await executeInteraction(params);
              else if (method === 'get_schema') payload = getSchema(params?.dataHandleId);
              else if (method === 'inspect_data') payload = await inspectData(params);
              else if (method === 'rollback') payload = rollbackToSnapshot(params?.snapshotId);
              else payload = { ok: false, code: VACP_ERROR_CODES.UNKNOWN_ACTION, error: `Unknown RPC method: ${method}` };
            } catch (err) {
              payload = { ok: false, code: VACP_ERROR_CODES.EXECUTION_ERROR, error: err?.message || 'RPC failure' };
            }

            try {
              client.publish({
                destination: '/app/vacp/rpc-response',
                body: JSON.stringify({
                  requestId,
                  method,
                  ok: Boolean(payload?.ok ?? true),
                  payload,
                }),
              });
            } catch {
              // Ignore publish failure if disconnected
            }
          });
        },
        onStompError: () => {},
        onWebSocketError: () => {},
      });
      client.activate();
    } catch {
      // Optional STOMP bridge must never break page rendering
    }

    return () => {
      if (client) {
        try {
          client.deactivate();
        } catch {}
      }
    };
  }, [
    token,
    role,
    getCapabilities,
    getState,
    executeInteraction,
    getSchema,
    inspectData,
    rollbackToSnapshot,
  ]);

  const value = useMemo(
    () => ({
      protocolVersion: VACP_PROTOCOL_VERSION,
      runtimeVersion,
      registerEntity,
      setStateValue,
      removeStateValue,
      rollbackHandlersRef,
      registerAction,
      registerDataHandle,
      getCapabilities,
      getState,
      executeInteraction,
      getSchema,
      inspectData,
      rollbackToSnapshot,
      getHistory,
    }),
    [
      runtimeVersion,
      registerEntity,
      setStateValue,
      removeStateValue,
      registerAction,
      registerDataHandle,
      getCapabilities,
      getState,
      executeInteraction,
      getSchema,
      inspectData,
      rollbackToSnapshot,
      getHistory,
    ]
  );

  return <VacpContext.Provider value={value}>{children}</VacpContext.Provider>;
}

export function useVacp() {
  const ctx = useContext(VacpContext);
  if (!ctx) {
    throw new Error('useVacp must be used within a VacpProvider');
  }
  return ctx;
}

/**
 * Register a semantic entity node (and optional directed edges) in the VACP Capability Graph.
 */
export function useVacpEntity({
  id,
  kind = 'view',
  title,
  description = '',
  edges = [],
  domAgentId = null,
  dataHandleId = null,
  roleScope = null,
}) {
  const { registerEntity } = useVacp();
  const edgesKey = JSON.stringify(edges || []);

  useEffect(() => {
    if (!id) return undefined;
    return registerEntity({
      id,
      kind,
      title,
      description,
      edges: JSON.parse(edgesKey),
      domAgentId,
      dataHandleId,
      roleScope,
    });
  }, [registerEntity, id, kind, title, description, edgesKey, domAgentId, dataHandleId, roleScope]);
}

/**
 * Bind a live React state value to a VACP StateSnapshot refId.
 */
export function useVacpState(refId, value, options = {}) {
  const { setStateValue, removeStateValue, rollbackHandlersRef } = useVacp();
  const serialized = JSON.stringify(value ?? null);
  const bucket = options?.bucket;
  const onRollbackRef = useRef(options?.onRollback);
  onRollbackRef.current = options?.onRollback;

  useEffect(() => {
    if (!refId) return undefined;
    if (typeof onRollbackRef.current === 'function') {
      rollbackHandlersRef.current.set(refId, (prevVal) => onRollbackRef.current?.(prevVal));
    }
    return () => {
      rollbackHandlersRef.current.delete(refId);
    };
  }, [refId, rollbackHandlersRef]);

  useEffect(() => {
    if (!refId) return;
    setStateValue(refId, JSON.parse(serialized), { bucket });
  }, [refId, serialized, bucket, setStateValue]);

  useEffect(() => {
    return () => {
      if (refId) removeStateValue(refId, bucket);
    };
  }, [refId, bucket, removeStateValue]);
}

/**
 * Register a semantic action in the VACP Action Catalog with dynamic enabled/disabled gating.
 */
export function useVacpAction({
  id,
  targetRef = null,
  title,
  description = '',
  risk = 'read',
  parametersSchema = { type: 'object', properties: {} },
  enabled = true,
  disabledReason = null,
  idempotent = false,
  roleScope = null,
  domAgentId = null,
  handler,
}) {
  const { registerAction } = useVacp();
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  const schemaKey = JSON.stringify(parametersSchema || {});

  useEffect(() => {
    if (!id) return undefined;
    return registerAction({
      id,
      targetRef,
      title,
      description,
      risk,
      parametersSchema: JSON.parse(schemaKey),
      enabled,
      disabledReason,
      idempotent,
      roleScope,
      domAgentId,
      handlerRef,
    });
  }, [
    registerAction,
    id,
    targetRef,
    title,
    description,
    risk,
    schemaKey,
    enabled,
    disabledReason,
    idempotent,
    roleScope,
    domAgentId,
  ]);
}

/**
 * Bind a structured dataset handle (vacp_schema / vacp_inspect_data) to the current portal.
 */
export function useVacpDataHandle(dataHandleId, { schema, queryFn }) {
  const { registerDataHandle } = useVacp();
  const queryFnRef = useRef(queryFn);
  queryFnRef.current = queryFn;
  const schemaKey = JSON.stringify(schema || {});

  useEffect(() => {
    if (!dataHandleId) return undefined;
    return registerDataHandle(dataHandleId, {
      schema: JSON.parse(schemaKey),
      queryFnRef,
    });
  }, [registerDataHandle, dataHandleId, schemaKey]);
}
