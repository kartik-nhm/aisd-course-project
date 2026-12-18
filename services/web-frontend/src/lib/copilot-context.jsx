'use client';

import React, {
  createContext,
  useContext,
  useState,
  useRef,
  useCallback,
  useEffect,
  useMemo,
} from 'react';
import { usePathname } from 'next/navigation';
import { BACKEND_BASE_URL } from '@/lib/runtime-config';
import { useAuth } from '@/lib/auth-context';
import { useVacp } from '@/lib/vacp/VacpProvider';

const CopilotContext = createContext(null);

/**
 * Sanitize an arbitrary identifier into a stable, PII-free DOM slug.
 * Strips email domains and replaces spaces/punctuation with hyphens.
 */
export function toAgentSlug(value, fallback = 'item') {
  const raw = String(value || '').trim();
  if (!raw) return fallback;
  const withoutDomain = raw.includes('@') ? raw.split('@')[0] : raw;
  const slug = withoutDomain
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || fallback;
}

function makeId(prefix = 'cp') {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Optional progressive-enhancement bridge for experimental navigator.modelContext (WebMCP).
 * Never required; fails silently if unsupported or if API shape differs.
 */
function syncWebMcpTool(action, toolDef) {
  if (typeof navigator === 'undefined') return;
  const mc = navigator.modelContext;
  if (!mc) return;
  try {
    if (action === 'register' && typeof mc.registerTool === 'function') {
      mc.registerTool({
        name: toolDef.name,
        description: toolDef.description || '',
        inputSchema: toolDef.parametersSchema || { type: 'object', properties: {} },
        execute: async (input) => {
          if (toolDef.risk === 'clinical-sign') {
            return {
              blocked: true,
              reason: 'Clinical signing requires direct physician review and click.',
            };
          }
          if (typeof toolDef.handler === 'function') {
            return await toolDef.handler(input || {});
          }
          return { ok: false, error: 'Handler unavailable' };
        },
      });
    } else if (action === 'unregister' && typeof mc.unregisterTool === 'function') {
      mc.unregisterTool(toolDef.name);
    }
  } catch {
    // Experimental WebMCP API is strictly optional
  }
}

export function CopilotProvider({ children }) {
  const pathname = usePathname() || '/';
  const { user, token } = useAuth();
  const vacp = useVacp();

  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamError, setStreamError] = useState(null);
  const [pendingAction, setPendingAction] = useState(null);
  const [spotlightTarget, setSpotlightTarget] = useState({
    agentId: null,
    entityId: null,
    label: null,
    risk: null,
  });
  const [webMcpAvailable, setWebMcpAvailable] = useState(false);
  const [registryVersion, setRegistryVersion] = useState(0);

  // Registry map: toolName -> { name, description, risk, parametersSchema, targetAgentId, targetEntityId, handler }
  const toolRegistryRef = useRef(new Map());
  const abortControllerRef = useRef(null);
  const spotlightTimerRef = useRef(null);

  useEffect(() => {
    if (typeof navigator !== 'undefined' && Boolean(navigator.modelContext)) {
      setWebMcpAvailable(true);
    }
  }, []);

  const clearSpotlight = useCallback(() => {
    if (spotlightTimerRef.current) {
      clearTimeout(spotlightTimerRef.current);
      spotlightTimerRef.current = null;
    }
    setSpotlightTarget({ agentId: null, entityId: null, label: null, risk: null });
  }, []);

  const setSpotlight = useCallback((agentId, entityId = null, label = null, risk = 'read', autoClearMs = 6500) => {
    if (spotlightTimerRef.current) {
      clearTimeout(spotlightTimerRef.current);
      spotlightTimerRef.current = null;
    }
    if (!agentId) {
      setSpotlightTarget({ agentId: null, entityId: null, label: null, risk: null });
      return;
    }
    setSpotlightTarget({
      agentId,
      entityId: entityId || null,
      label: label || null,
      risk: risk || 'read',
    });
    if (autoClearMs > 0) {
      spotlightTimerRef.current = setTimeout(() => {
        setSpotlightTarget({ agentId: null, entityId: null, label: null, risk: null });
      }, autoClearMs);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (spotlightTimerRef.current) clearTimeout(spotlightTimerRef.current);
    };
  }, []);

  // Bridge VACP runtime spotlight events into AgentAnnotatorOverlay
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onVacpSpotlight = (evt) => {
      const detail = evt?.detail || {};
      if (detail.agentId) {
        setSpotlight(
          detail.agentId,
          detail.entityId || null,
          detail.label || null,
          detail.risk || 'read',
          detail.risk === 'clinical-sign' ? 8000 : 5500
        );
      }
    };
    window.addEventListener('telehealth:vacp-spotlight', onVacpSpotlight);
    return () => window.removeEventListener('telehealth:vacp-spotlight', onVacpSpotlight);
  }, [setSpotlight]);

  const registerTool = useCallback((toolDef) => {
    if (!toolDef?.name || typeof toolDef.handler !== 'function') {
      return () => {};
    }
    const existing = toolRegistryRef.current.get(toolDef.name);
    const nextMeta = JSON.stringify({
      name: toolDef.name,
      description: toolDef.description || '',
      risk: toolDef.risk || 'read',
      parametersSchema: toolDef.parametersSchema || { type: 'object', properties: {} },
      targetAgentId: toolDef.targetAgentId || null,
      targetEntityId: toolDef.targetEntityId || null,
    });
    const prevMeta = existing?._metaKey;

    const normalized = {
      name: toolDef.name,
      description: toolDef.description || '',
      risk: toolDef.risk || 'read',
      parametersSchema: toolDef.parametersSchema || { type: 'object', properties: {} },
      targetAgentId: toolDef.targetAgentId || null,
      targetEntityId: toolDef.targetEntityId || null,
      handler: toolDef.handler,
      _metaKey: nextMeta,
    };
    toolRegistryRef.current.set(normalized.name, normalized);
    syncWebMcpTool('register', normalized);
    if (prevMeta !== nextMeta) {
      setRegistryVersion((v) => v + 1);
    }

    return () => {
      const current = toolRegistryRef.current.get(normalized.name);
      if (current === normalized) {
        toolRegistryRef.current.delete(normalized.name);
        syncWebMcpTool('unregister', normalized);
        setRegistryVersion((v) => v + 1);
      }
    };
  }, []);

  const unregisterTool = useCallback((name) => {
    const existing = toolRegistryRef.current.get(name);
    if (existing) {
      toolRegistryRef.current.delete(name);
      syncWebMcpTool('unregister', existing);
      setRegistryVersion((v) => v + 1);
    }
  }, []);

  const registeredTools = useMemo(() => {
    return Array.from(toolRegistryRef.current.values()).map(
      ({ name, description, risk, parametersSchema, targetAgentId, targetEntityId }) => ({
        name,
        description,
        risk,
        parametersSchema,
        targetAgentId,
        targetEntityId,
      })
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [registryVersion]);

  const appendAssistantNotice = useCallback((content, toolCalls = []) => {
    setMessages((prev) => [
      ...prev,
      {
        id: makeId('asst'),
        role: 'assistant',
        content,
        toolCalls,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      },
    ]);
  }, []);

  /**
   * Queue or execute a UI tool registered in CopilotToolRegistry, enforcing risk tiers:
   * - 'read': executes immediately and briefly spotlights target control
   * - 'write': opens Human Confirmation Gate + spotlights target control
   * - 'clinical-sign': NEVER auto-executes; opens clinical boundary notice + spotlights sign button
   */
  const invokeUiTool = useCallback(
    async (toolName, params = {}, options = {}) => {
      const tool = toolRegistryRef.current.get(toolName);
      if (!tool) {
        return { ok: false, error: `UI tool "${toolName}" is not registered on ${pathname}` };
      }

      const effectiveTargetId = options.targetAgentId || tool.targetAgentId;
      const effectiveEntityId = options.targetEntityId || tool.targetEntityId || null;

      if (tool.risk === 'clinical-sign') {
        const signTarget = effectiveTargetId || 'doctor.btn.sign-rx';
        setSpotlight(
          signTarget,
          effectiveEntityId,
          'Physician Review & Direct Click Required',
          'clinical-sign',
          0
        );
        setPendingAction({
          id: makeId('confirm'),
          type: 'ui',
          toolName: tool.name,
          action: tool.name,
          description:
            options.description ||
            'Clinical signing boundary: AI cannot sign prescriptions. Review safety checks and click "Sign & Issue Prescription (PDF)" directly.',
          params,
          risk: 'clinical-sign',
          targetAgentId: signTarget,
          targetEntityId: effectiveEntityId,
        });
        return { ok: false, blocked: true, risk: 'clinical-sign' };
      }

      if (tool.risk === 'write' && !options.bypassGate) {
        if (effectiveTargetId) {
          setSpotlight(
            effectiveTargetId,
            effectiveEntityId,
            `Pending Confirmation: ${tool.name}`,
            'write',
            0
          );
        }
        setPendingAction({
          id: makeId('confirm'),
          type: 'ui',
          toolName: tool.name,
          action: tool.name,
          description: options.description || tool.description || `Execute UI action ${tool.name}`,
          params,
          risk: 'write',
          targetAgentId: effectiveTargetId,
          targetEntityId: effectiveEntityId,
        });
        return { ok: true, queuedForConfirmation: true };
      }

      if (effectiveTargetId) {
        setSpotlight(effectiveTargetId, effectiveEntityId, `Copilot: ${tool.name}`, 'read', 5000);
      }
      const result = await tool.handler(params);
      return { ok: true, result };
    },
    [pathname, setSpotlight]
  );

  const cancelPendingAction = useCallback(() => {
    setPendingAction((curr) => {
      if (curr) {
        appendAssistantNotice(`Cancelled action "${curr.action || curr.toolName}". No changes were applied.`);
      }
      return null;
    });
    clearSpotlight();
  }, [appendAssistantNotice, clearSpotlight]);

  const confirmPendingAction = useCallback(async () => {
    const current = pendingAction;
    if (!current) return;

    // Hard UI boundary: clinical-sign NEVER auto-executes
    if (current.risk === 'clinical-sign') {
      const signTarget = current.targetAgentId || 'doctor.btn.sign-rx';
      setSpotlight(
        signTarget,
        current.targetEntityId,
        'Click "Sign & Issue Prescription (PDF)" directly',
        'clinical-sign',
        8000
      );
      setPendingAction(null);
      appendAssistantNotice(
        'Prescription signing cannot be automated by AI. I have highlighted the "Sign & Issue Prescription (PDF)" button—please review all medicines and click it directly.'
      );
      return;
    }

    setPendingAction(null);

    if (current.type === 'vacp') {
      const res = await vacp.executeInteraction({
        actionId: current.actionId || current.toolName,
        params: current.params || {},
        expectedSnapshotId: current.expectedSnapshotId,
        confirmationNonce: current.confirmationNonce || 'human-ui-confirmed',
        idempotencyKey: current.idempotencyKey,
        _humanConfirmed: true,
      });
      if (!res?.ok) {
        if (res?.code !== 'CLINICAL_SIGN_BLOCKED') clearSpotlight();
        appendAssistantNotice(
          `VACP action "${current.actionId || current.toolName}" returned ${res?.code || 'ERROR'}: ${res?.error || 'Execution failed'}`
        );
      } else {
        appendAssistantNotice(`Executed VACP action "${current.actionId || current.toolName}".`, [
          {
            id: makeId('tc'),
            name: current.actionId || current.toolName,
            status: 'completed',
            risk: current.risk || 'write',
            result: res.result,
          },
        ]);
      }
      return;
    }

    if (current.type === 'ui' || toolRegistryRef.current.has(current.toolName)) {
      const tool = toolRegistryRef.current.get(current.toolName);
      if (!tool) {
        clearSpotlight();
        appendAssistantNotice(`Action "${current.toolName}" is no longer available on this page.`);
        return;
      }
      try {
        const result = await tool.handler(current.params || {});
        if (current.targetAgentId) {
          setSpotlight(
            current.targetAgentId,
            current.targetEntityId,
            `Executed: ${current.toolName}`,
            'read',
            4500
          );
        } else {
          clearSpotlight();
        }
        appendAssistantNotice(`Executed "${current.toolName}" after confirmation.`, [
          {
            id: makeId('tc'),
            name: current.toolName,
            status: 'completed',
            risk: current.risk,
            result,
          },
        ]);
      } catch (err) {
        clearSpotlight();
        appendAssistantNotice(`Failed to execute "${current.toolName}": ${err.message || 'Unknown error'}`);
      }
      return;
    }

    // Server-issued confirmation nonce execution
    const activeToken =
      token || (typeof window !== 'undefined' ? window.localStorage.getItem('token') : null);
    const headers = { 'Content-Type': 'application/json' };
    if (activeToken) headers.Authorization = `Bearer ${activeToken}`;

    try {
      const res = await fetch(`${BACKEND_BASE_URL}/api/copilot/confirm`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          confirmationNonce: current.confirmationNonce,
          action: current.action || current.toolName,
          toolName: current.toolName,
          params: current.params || {},
          idempotencyKey: current.idempotencyKey || current.id,
          approved: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || data?.message || `Confirmation failed (HTTP ${res.status})`);
      }
      if (current.targetAgentId) {
        setSpotlight(
          current.targetAgentId,
          current.targetEntityId,
          `Confirmed: ${current.toolName || current.action}`,
          'read',
          4500
        );
      } else {
        clearSpotlight();
      }
      appendAssistantNotice(
        data?.message || `Confirmed and executed "${current.action || current.toolName}".`,
        [
          {
            id: makeId('tc'),
            name: current.toolName || current.action,
            status: 'completed',
            risk: current.risk || 'write',
            result: data,
          },
        ]
      );
    } catch (err) {
      clearSpotlight();
      appendAssistantNotice(
        `Server confirmation failed for "${current.action || current.toolName}": ${err.message || 'Network error'}`
      );
    }
  }, [pendingAction, token, setSpotlight, clearSpotlight, appendAssistantNotice]);

  const stopStreaming = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setIsStreaming(false);
  }, []);

  const clearConversation = useCallback(() => {
    stopStreaming();
    setMessages([]);
    setStreamError(null);
    setPendingAction(null);
    clearSpotlight();
  }, [stopStreaming, clearSpotlight]);

  const sendMessage = useCallback(
    async (promptText, sendOptions = {}) => {
      const trimmed = String(promptText || '').trim();
      if (!trimmed || isStreaming) return;

      setStreamError(null);
      const userMsg = {
        id: makeId('usr'),
        role: 'user',
        content: trimmed,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      };

      const assistantId = makeId('asst');
      const initialAssistantMsg = {
        id: assistantId,
        role: 'assistant',
        content: '',
        toolCalls: [],
        streaming: true,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      };

      const historySnapshot = messages.slice(-8).map((m) => ({
        role: m.role,
        content: m.content,
      }));

      setMessages((prev) => [...prev, userMsg, initialAssistantMsg]);
      setIsStreaming(true);

      const controller = new AbortController();
      abortControllerRef.current = controller;

      const updateAssistant = (updater) => {
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantId ? updater(m) : m))
        );
      };

      const handleSsePayload = async (eventName, rawData) => {
        if (!rawData || rawData === '[DONE]') return;
        let parsed = null;
        try {
          parsed = JSON.parse(rawData);
        } catch {
          parsed = { text: rawData };
        }

        const kind = eventName || parsed?.type || parsed?.event || 'message';

        if (kind === 'token' || kind === 'delta' || kind === 'text' || kind === 'message') {
          const chunk = parsed?.delta ?? parsed?.token ?? parsed?.text ?? parsed?.content ?? '';
          if (chunk) {
            updateAssistant((m) => ({ ...m, content: `${m.content}${chunk}` }));
          }
          if (parsed?.spotlightAgentId) {
            setSpotlight(
              parsed.spotlightAgentId,
              parsed.spotlightEntityId || null,
              parsed.spotlightLabel || null,
              parsed.risk || 'read'
            );
          }
          return;
        }

        if (kind === 'tool_call' || kind === 'tool_start') {
          const tc = {
            id: parsed?.id || parsed?.toolCallId || makeId('tc'),
            name: parsed?.name || parsed?.toolName || 'tool',
            status: 'running',
            risk: parsed?.risk || 'read',
            args: parsed?.args || parsed?.params || {},
          };
          updateAssistant((m) => ({
            ...m,
            toolCalls: [...(m.toolCalls || []), tc],
          }));
          return;
        }

        if (kind === 'tool_result') {
          const targetName = parsed?.name || parsed?.toolName;
          const targetId = parsed?.id || parsed?.toolCallId;
          updateAssistant((m) => ({
            ...m,
            toolCalls: (m.toolCalls || []).map((tc) =>
              (targetId && tc.id === targetId) || (targetName && tc.name === targetName && tc.status === 'running')
                ? { ...tc, status: parsed?.error ? 'error' : 'completed', result: parsed?.result }
                : tc
            ),
          }));
          return;
        }

        if (kind === 'ui_action' || kind === 'ui_tool') {
          const actionId = parsed?.actionId || parsed?.toolName || parsed?.name || parsed?.action;
          const params = parsed?.params || parsed?.args || {};

          const vacpCaps = vacp.getCapabilities({ includeDisabled: true });
          const vacpAction = vacpCaps.actions.find((a) => a.id === actionId);

          if (vacpAction) {
            const domTarget = parsed?.targetAgentId || vacpAction.domAgentId;
            if (vacpAction.risk === 'clinical-sign' || vacpAction.executableByAgent === false) {
              await vacp.executeInteraction({ actionId });
              setPendingAction({
                id: makeId('confirm'),
                type: 'vacp',
                actionId,
                toolName: actionId,
                action: vacpAction.title || actionId,
                description:
                  parsed?.description ||
                  'Clinical signing boundary: AI cannot sign prescriptions. Review safety checks and click "Sign & Issue Prescription (PDF)" directly.',
                params,
                risk: 'clinical-sign',
                targetAgentId: domTarget || 'doctor.btn.sign-rx',
                targetEntityId: parsed?.targetEntityId || null,
              });
              updateAssistant((m) => ({
                ...m,
                toolCalls: [
                  ...(m.toolCalls || []),
                  { id: makeId('tc'), name: actionId, status: 'blocked', risk: 'clinical-sign' },
                ],
              }));
              return;
            }

            if (vacpAction.risk === 'write') {
              if (domTarget) {
                setSpotlight(domTarget, parsed?.targetEntityId || null, `Pending Confirmation: ${actionId}`, 'write', 0);
              }
              setPendingAction({
                id: makeId('confirm'),
                type: 'vacp',
                actionId,
                toolName: actionId,
                action: vacpAction.title || actionId,
                description: parsed?.description || vacpAction.description,
                params,
                expectedSnapshotId: parsed?.expectedSnapshotId || vacpCaps.snapshotId,
                idempotencyKey: parsed?.idempotencyKey || makeId('idem'),
                risk: 'write',
                targetAgentId: domTarget,
                targetEntityId: parsed?.targetEntityId || null,
              });
              updateAssistant((m) => ({
                ...m,
                toolCalls: [
                  ...(m.toolCalls || []),
                  { id: makeId('tc'), name: actionId, status: 'awaiting_confirmation', risk: 'write' },
                ],
              }));
              return;
            }

            const execOutcome = await vacp.executeInteraction({
              actionId,
              params,
              expectedSnapshotId: parsed?.expectedSnapshotId,
            });
            updateAssistant((m) => ({
              ...m,
              toolCalls: [
                ...(m.toolCalls || []),
                {
                  id: makeId('tc'),
                  name: actionId,
                  status: execOutcome.ok ? 'completed' : 'error',
                  risk: vacpAction.risk,
                  result: execOutcome,
                },
              ],
            }));
            return;
          }

          const outcome = await invokeUiTool(actionId, params, {
            targetAgentId: parsed?.targetAgentId,
            targetEntityId: parsed?.targetEntityId,
            description: parsed?.description,
          });
          updateAssistant((m) => ({
            ...m,
            toolCalls: [
              ...(m.toolCalls || []),
              {
                id: makeId('tc'),
                name: actionId,
                status: outcome.blocked
                  ? 'blocked'
                  : outcome.queuedForConfirmation
                  ? 'awaiting_confirmation'
                  : outcome.ok
                  ? 'completed'
                  : 'error',
                risk: outcome.risk || 'read',
              },
            ],
          }));
          return;
        }

        if (kind === 'confirmation_required') {
          const risk = parsed?.risk || (parsed?.action === 'sign_prescription' ? 'clinical-sign' : 'write');
          const targetAgentId =
            parsed?.targetAgentId ||
            (risk === 'clinical-sign' ? 'doctor.btn.sign-rx' : null);

          if (targetAgentId) {
            setSpotlight(
              targetAgentId,
              parsed?.targetEntityId || null,
              risk === 'clinical-sign'
                ? 'Physician Must Review & Click Directly'
                : `Confirm: ${parsed?.action || parsed?.toolName || 'Action'}`,
              risk,
              0
            );
          }

          setPendingAction({
            id: parsed?.id || makeId('confirm'),
            type: toolRegistryRef.current.has(parsed?.toolName) ? 'ui' : 'server',
            action: parsed?.action || parsed?.toolName || 'Pending Action',
            toolName: parsed?.toolName || parsed?.action || 'action',
            description:
              parsed?.description ||
              (risk === 'clinical-sign'
                ? 'Physician direct review and click required to sign prescription.'
                : 'Please review the parameters below before executing.'),
            params: parsed?.params || parsed?.args || {},
            risk,
            confirmationNonce: parsed?.confirmationNonce || parsed?.nonce || null,
            idempotencyKey: parsed?.idempotencyKey || makeId('idem'),
            targetAgentId,
            targetEntityId: parsed?.targetEntityId || null,
          });

          updateAssistant((m) => ({
            ...m,
            toolCalls: [
              ...(m.toolCalls || []),
              {
                id: makeId('tc'),
                name: parsed?.toolName || parsed?.action || 'confirmation',
                status: risk === 'clinical-sign' ? 'blocked' : 'awaiting_confirmation',
                risk,
              },
            ],
          }));
          return;
        }

        if (kind === 'spotlight') {
          setSpotlight(
            parsed?.agentId || parsed?.targetAgentId,
            parsed?.entityId || parsed?.targetEntityId || null,
            parsed?.label || null,
            parsed?.risk || 'read'
          );
          return;
        }

        if (kind === 'error') {
          const msg = parsed?.error || parsed?.message || 'Copilot stream error';
          setStreamError(msg);
          updateAssistant((m) => ({
            ...m,
            content: m.content || msg,
            error: true,
          }));
        }
      };

      try {
        const activeToken =
          token || (typeof window !== 'undefined' ? window.localStorage.getItem('token') : null);
        const headers = {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream, application/json',
        };
        if (activeToken) {
          headers.Authorization = `Bearer ${activeToken}`;
        }

        const res = await fetch(`${BACKEND_BASE_URL}/api/copilot/stream`, {
          method: 'POST',
          headers,
          signal: controller.signal,
          body: JSON.stringify({
            message: trimmed,
            route: pathname,
            role: user?.role || 'guest',
            history: historySnapshot,
            // Sent only when the user just shared their location for this request.
            ...(sendOptions.location ? { clientLocation: sendOptions.location } : {}),
            // The user already declined or could not share a location: do not ask the browser again.
            ...(sendOptions.locationFailed ? { clientLocationFailed: true } : {}),
            vacpCapabilities: vacp.getCapabilities(),
            vacpState: vacp.getState(),
            uiTools: Array.from(toolRegistryRef.current.values()).map((t) => ({
              name: t.name,
              description: t.description,
              risk: t.risk,
              parametersSchema: t.parametersSchema,
            })),
          }),
        });

        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          throw new Error(errBody?.error || errBody?.message || `Copilot endpoint returned HTTP ${res.status}`);
        }

        const contentType = res.headers.get('content-type') || '';
        if (contentType.includes('application/json') || !res.body) {
          const json = await res.json();
          const answer = json?.answer || json?.message || json?.content || '';
          if (answer) {
            updateAssistant((m) => ({ ...m, content: answer }));
          }
          if (json?.confirmationRequired) {
            await handleSsePayload('confirmation_required', JSON.stringify(json.confirmationRequired));
          }
          if (Array.isArray(json?.uiActions)) {
            for (const act of json.uiActions) {
              await handleSsePayload('ui_action', JSON.stringify(act));
            }
          }
        } else {
          const reader = res.body.getReader();
          const decoder = new TextDecoder('utf-8');
          let buffer = '';
          let currentEvent = 'message';
          let currentDataLines = [];

          const flushFrame = async () => {
            if (currentDataLines.length === 0) return;
            const joined = currentDataLines.join('\n');
            const evt = currentEvent;
            currentEvent = 'message';
            currentDataLines = [];
            await handleSsePayload(evt, joined);
          };

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() ?? '';

            for (const line of lines) {
              if (line === '') {
                await flushFrame();
              } else if (line.startsWith('event:')) {
                currentEvent = line.slice(6).trim();
              } else if (line.startsWith('data:')) {
                currentDataLines.push(line.slice(5).trimStart());
              }
            }
          }
          await flushFrame();
        }
      } catch (err) {
        if (err?.name === 'AbortError') {
          updateAssistant((m) => ({
            ...m,
            content: m.content ? `${m.content}\n\n[Stopped by user]` : '[Generation stopped]',
          }));
        } else {
          const msg = err?.message || 'Unable to reach Copilot stream';
          setStreamError(msg);
          updateAssistant((m) => ({
            ...m,
            error: true,
            content:
              m.content ||
              `Copilot stream unavailable (${msg}). You can still run registered page UI tools below to preview grounded actions and confirmation gates.`,
          }));
        }
      } finally {
        abortControllerRef.current = null;
        setIsStreaming(false);
        updateAssistant((m) => ({ ...m, streaming: false }));
      }
    },
    [isStreaming, messages, pathname, user?.role, token, invokeUiTool, setSpotlight, vacp]
  );

  // Built-in tool: ask the browser for the user's location (the browser shows its own permission prompt),
  // then re-ask the copilot with those coordinates. The location goes only to this app's own API.
  const pendingResendRef = useRef(null);
  useEffect(() => {
    return registerTool({
      name: 'ui_get_user_location',
      description: 'Ask the browser for the user\'s current location (the user approves it in the browser prompt) to find nearby services.',
      risk: 'read',
      parametersSchema: { type: 'object', properties: { resendMessage: { type: 'string' } } },
      handler: async ({ resendMessage = '' } = {}) => {
        const insecure = typeof window !== 'undefined' && window.isSecureContext === false;
        if (insecure || typeof navigator === 'undefined' || !navigator.geolocation) {
          // Fall back at once to the pincode saved on the profile (the answer says which one it used).
          if (resendMessage) pendingResendRef.current = { text: resendMessage, location: null, failed: true };
          return { ok: false, error: 'LOCATION_UNAVAILABLE' };
        }
        try {
          const pos = await new Promise((resolve, reject) =>
            navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: false, timeout: 12000, maximumAge: 300000 })
          );
          const location = {
            lat: Number(pos.coords.latitude.toFixed(5)),
            lng: Number(pos.coords.longitude.toFixed(5)),
          };
          if (resendMessage) pendingResendRef.current = { text: resendMessage, location };
          return { ok: true, located: true };
        } catch (err) {
          const denied = err && err.code === 1;
          if (resendMessage) pendingResendRef.current = { text: resendMessage, location: null, failed: true };
          return { ok: false, error: denied ? 'LOCATION_DENIED' : 'LOCATION_FAILED' };
        }
      },
    });
  }, [registerTool, appendAssistantNotice]);

  // Once the current answer has finished, ask again with the shared location.
  useEffect(() => {
    if (isStreaming || !pendingResendRef.current) return;
    const { text, location, failed } = pendingResendRef.current;
    pendingResendRef.current = null;
    if (failed) sendMessage(text, { locationFailed: true });
    else sendMessage(`${text} (using my current location)`, { location });
  }, [isStreaming, sendMessage]);

  const value = {
    isOpen,
    setIsOpen,
    openDrawer: () => setIsOpen(true),
    closeDrawer: () => setIsOpen(false),
    toggleDrawer: () => setIsOpen((prev) => !prev),
    messages,
    isStreaming,
    streamError,
    sendMessage,
    stopStreaming,
    clearConversation,
    pendingAction,
    setPendingAction,
    confirmPendingAction,
    cancelPendingAction,
    spotlightAgentId: spotlightTarget.agentId,
    spotlightEntityId: spotlightTarget.entityId,
    spotlightLabel: spotlightTarget.label,
    spotlightRisk: spotlightTarget.risk,
    setSpotlight,
    clearSpotlight,
    registerTool,
    unregisterTool,
    registeredTools,
    invokeUiTool,
    webMcpAvailable,
    currentRoute: pathname,
  };

  return <CopilotContext.Provider value={value}>{children}</CopilotContext.Provider>;
}

export function useCopilot() {
  const ctx = useContext(CopilotContext);
  if (!ctx) {
    throw new Error('useCopilot must be used within a CopilotProvider');
  }
  return ctx;
}
