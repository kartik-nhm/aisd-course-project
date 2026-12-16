'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import Link from 'next/link';
import { Client } from '@stomp/stompjs';
import Header from '@/components/Header';
import { BACKEND_BASE_URL, WEBSOCKET_URL } from '@/lib/runtime-config';
import { useAuth } from '@/lib/auth-context';
import { useCopilot, toAgentSlug } from '@/lib/copilot-context';
import {
  useVacpEntity,
  useVacpState,
  useVacpAction,
  useVacpDataHandle,
} from '@/lib/vacp/VacpProvider';
import { inspectBackendOrLocalData } from '@/lib/vacp/schema';
import { RefreshCw, Package, X, ShieldAlert } from 'lucide-react';

function getAlertKey(alert) {
  return alert?.alertId || `${alert?.pincode || 'unknown'}-${alert?.condition || 'unknown'}`;
}

function dedupeAlerts(list = []) {
  const seen = new Map();
  for (const item of list) {
    if (!item) continue;
    const key = getAlertKey(item);
    if (!seen.has(key)) {
      seen.set(key, item);
    }
  }
  return Array.from(seen.values());
}

const OUTCOME_REASON_OPTIONS = [
  { value: '', label: 'Outcome (optional)' },
  { value: 'CONFIRMED_SHORTAGE', label: 'Confirmed Shortage' },
  { value: 'RESTOCKED', label: 'Restocked' },
  { value: 'ALREADY_SUFFICIENT', label: 'Already Sufficient' },
  { value: 'FALSE_ALARM', label: 'False Alarm' },
];

function getStatusBadge(status = 'ACTIVE') {
  const norm = String(status || 'ACTIVE').toUpperCase();
  if (norm === 'RESOLVED') {
    return 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30';
  }
  if (norm === 'ACKNOWLEDGED') {
    return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
  }
  return 'bg-rose-500/20 text-rose-400 border-rose-500/30';
}

export default function PharmacyAlertsPage() {
  const { user, token, demoLogin, authFetch } = useAuth();
  const { registerTool } = useCopilot();
  const isPharmacist = Boolean(user && String(user.role || '').toLowerCase().includes('pharmacist'));

  const [pincode, setPincode] = useState('560001');
  const [alerts, setAlerts] = useState([]);
  const [selectedAlertId, setSelectedAlertId] = useState(null);
  const [outcomeReasons, setOutcomeReasons] = useState({});
  const [pharmacyCount, setPharmacyCount] = useState(null);
  const [isConnected, setIsConnected] = useState(false);
  const [latestSurgeToast, setLatestSurgeToast] = useState(null);
  const [loading, setLoading] = useState(true);
  const [simulating, setSimulating] = useState(false);
  const [updatingAlertId, setUpdatingAlertId] = useState(null);
  const [statusError, setStatusError] = useState('');
  const [authPromptOpen, setAuthPromptOpen] = useState(false);
  const stompClientRef = useRef(null);
  const toastTimerRef = useRef(null);

  const fetchAlerts = useCallback(async (pin) => {
    try {
      setLoading(true);
      const res = await authFetch(`/api/pharmacy/alerts?pincode=${encodeURIComponent(pin)}`);
      const data = await res.json();
      if (data?.alerts) {
        setAlerts(dedupeAlerts(data.alerts));
      }
    } catch (err) {
      console.error('Failed to fetch alerts:', err);
    } finally {
      setLoading(false);
    }
  }, [authFetch]);

  const fetchPharmacyCount = useCallback(async (pin) => {
    try {
      const res = await fetch(`${BACKEND_BASE_URL}/api/pharmacy/list?pincode=${encodeURIComponent(pin)}`);
      const data = await res.json();
      const list = Array.isArray(data) ? data : data.pharmacies || data.stores || [];
      setPharmacyCount(list.length);
    } catch (err) {
      console.error('Failed to fetch regional pharmacy count:', err);
      setPharmacyCount(0);
    }
  }, []);

  useEffect(() => {
    fetchAlerts(pincode);
    fetchPharmacyCount(pincode);
  }, [pincode, fetchAlerts, fetchPharmacyCount]);

  useEffect(() => {
    return registerTool({
      name: 'ui_filter_alerts_pincode',
      description: 'Filter regional pharmacy outbreak alerts and supply counts by 6-digit pincode.',
      risk: 'read',
      targetAgentId: 'alerts.input.pincode',
      parametersSchema: {
        type: 'object',
        properties: {
          pincode: { type: 'string' },
        },
        required: ['pincode'],
      },
      handler: async ({ pincode: nextPin } = {}) => {
        const clean = String(nextPin || '').trim();
        if (!clean) return { updated: false, error: 'Pincode required' };
        setPincode(clean);
        return { pincode: clean };
      },
    });
  }, [registerTool]);

  const handleIncomingSurge = useCallback((newAlert) => {
    if (!newAlert) return;
    if (newAlert.type === 'ALERT_STATUS_UPDATED') {
      setAlerts((prev) => {
        if (newAlert.status === 'RESOLVED') {
          return prev.filter((item) => item.alertId !== newAlert.alertId);
        }
        return prev.map((item) =>
          item.alertId === newAlert.alertId ? { ...item, status: newAlert.status } : item
        );
      });
      return;
    }

    setLatestSurgeToast(newAlert);
    setAlerts((prev) => dedupeAlerts([newAlert, ...prev]));

    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setLatestSurgeToast(null);
    }, 8000);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Connect STOMP WebSocket for real-time alerts
  useEffect(() => {
    const activeToken =
      token || (typeof window !== 'undefined' ? window.localStorage.getItem('token') : '') || '';

    const client = new Client({
      brokerURL: WEBSOCKET_URL,
      connectHeaders: activeToken ? { token: activeToken } : {},
      reconnectDelay: 5000,
      heartbeatIncoming: 10000,
      heartbeatOutgoing: 10000,
      onConnect: () => {
        setIsConnected(true);

        client.subscribe(`/topic/pharmacy/alerts/${pincode}`, (message) => {
          try {
            const alertPayload = JSON.parse(message.body);
            handleIncomingSurge(alertPayload);
          } catch (e) {
            console.error('Error parsing STOMP alert payload:', e);
          }
        });

        client.subscribe('/topic/pharmacy/alerts', (message) => {
          try {
            const alertPayload = JSON.parse(message.body);
            if (alertPayload.pincode === pincode) {
              handleIncomingSurge(alertPayload);
            }
          } catch (e) {
            console.error('Error parsing global alert payload:', e);
          }
        });
      },
      onDisconnect: () => {
        setIsConnected(false);
      },
      onStompError: (frame) => {
        console.warn('[Pharmacy STOMP Status]:', frame.headers['message'] || 'Connection notice');
      },
    });

    client.activate();
    stompClientRef.current = client;

    return () => {
      if (client) client.deactivate();
    };
  }, [pincode, token, handleIncomingSurge]);

  const simulateSurge = async () => {
    setSimulating(true);
    setStatusError('');
    try {
      const res = await fetch(`${BACKEND_BASE_URL}/api/pharmacy/simulate-surge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pincode,
          condition: 'dengue',
          count: 5,
        }),
      });
      const data = await res.json();
      if (data.alert) {
        handleIncomingSurge(data.alert);
      }
      await fetchAlerts(pincode);
    } catch (e) {
      console.error('Simulate surge failed:', e);
      setStatusError('Failed to simulate regional outbreak surge.');
    } finally {
      setSimulating(false);
    }
  };

  const updateAlertStatus = async (alertId, nextStatus, overrideOutcomeReason) => {
    if (!alertId) {
      setStatusError('This live preview alert does not yet have a persisted alertId. Refresh to sync.');
      return { ok: false, error: 'Missing alertId' };
    }
    if (!isPharmacist) {
      setAuthPromptOpen(true);
      return { ok: false, error: 'Pharmacist authentication required' };
    }

    setStatusError('');
    setUpdatingAlertId(alertId);
    const selectedOutcome = overrideOutcomeReason || outcomeReasons[alertId] || '';
    try {
      const res = await authFetch(
        `${BACKEND_BASE_URL}/api/pharmacy/alerts/${encodeURIComponent(alertId)}/status`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            status: nextStatus,
            ...(selectedOutcome ? { outcomeReason: selectedOutcome } : {}),
          }),
        }
      );
      if (res.status === 401 || res.status === 403) {
        setAuthPromptOpen(true);
        return { ok: false, error: 'Pharmacist authorization required' };
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || data?.message || 'Unable to update alert status');
      }

      setAlerts((prev) =>
        prev.map((a) =>
          a.alertId === alertId
            ? { ...a, status: nextStatus, ...(selectedOutcome ? { outcomeReason: selectedOutcome } : {}) }
            : a
        )
      );
      if (nextStatus === 'RESOLVED') {
        await fetchAlerts(pincode);
      }
      return { ok: true, alertId, status: nextStatus, outcomeReason: selectedOutcome || null };
    } catch (err) {
      setStatusError(err.message || 'Failed to update alert status');
      return { ok: false, error: err.message || 'Failed to update alert status' };
    } finally {
      setUpdatingAlertId(null);
    }
  };

  // VACP Entities, State, Data Handles & Semantic Actions
  useVacpEntity({
    id: 'alerts.portal',
    kind: 'portal',
    title: 'Regional Pharmacy Surge Surveillance',
    description: 'Real-time disease outbreak alerts and regional pharmacy stock advisories.',
    edges: [
      { to: 'alerts.filter.pincode', relation: 'contains' },
      { to: 'alerts.table.active', relation: 'contains' },
    ],
  });

  useVacpEntity({
    id: 'alerts.filter.pincode',
    kind: 'control',
    title: 'Monitored Pincode Filter',
    description: '6-digit pincode filter controlling active alerts and regional store counts.',
    domAgentId: 'alerts.input.pincode',
    edges: [{ to: 'alerts.table.active', relation: 'filters' }],
  });

  useVacpEntity({
    id: 'alerts.table.active',
    kind: 'table',
    title: 'Active Regional Surge Advisories',
    description: 'Detected outbreak surge alerts with recommended medicines and status actions.',
    dataHandleId: 'pharmacy_alerts_ds',
    domAgentId: 'alerts.btn.acknowledge',
  });

  useVacpState('pincodeFilter', pincode, {
    bucket: 'params',
    onRollback: (prevVal) => setPincode(String(prevVal || '560001')),
  });
  useVacpState('selectedAlertId', selectedAlertId, {
    bucket: 'selections',
    onRollback: (prevVal) => setSelectedAlertId(prevVal || null),
  });
  useVacpState('activeSurgeCount', alerts.length, { bucket: 'summaryMetrics' });

  const alertsSchema = {
    dataHandleId: 'pharmacy_alerts_ds',
    description: 'Regional pharmacy surge alerts queryable by pincode, condition, severity, and status.',
    piiPolicy: 'no_pii',
    fields: [
      { name: 'alertId', type: 'string' },
      { name: 'pincode', type: 'string' },
      { name: 'condition', type: 'string' },
      { name: 'severity', type: 'string' },
      { name: 'status', type: 'string' },
      { name: 'queryCount', type: 'number' },
      { name: 'createdAt', type: 'string' },
    ],
  };

  useVacpDataHandle('pharmacy_alerts_ds', {
    schema: alertsSchema,
    queryFn: (query) =>
      inspectBackendOrLocalData({
        backendBaseUrl: BACKEND_BASE_URL,
        authFetch,
        query,
        localRows: alerts.map((a) => ({
          alertId: a.alertId || getAlertKey(a),
          pincode: a.pincode,
          condition: a.condition,
          severity: a.severity || 'ELEVATED_SURGE',
          status: String(a.status || 'ACTIVE').toUpperCase(),
          queryCount: Number(a.queryCount || 0),
          recommendedMedicines: a.recommendedMedicines || [],
          createdAt: a.createdAt || a.updatedAt || null,
        })),
        schema: alertsSchema,
      }),
  });

  const epiSchema = {
    dataHandleId: 'epidemiology_agg_ds',
    description: 'Anonymized epidemiological counts grouped by (pincode, condition, detectedLanguage); never exposes raw queryText or userId.',
    piiPolicy: 'aggregated_anonymized_only',
    fields: [
      { name: 'pincode', type: 'string' },
      { name: 'condition', type: 'string' },
      { name: 'detectedLanguage', type: 'string' },
      { name: 'queryCount', type: 'number' },
    ],
  };

  useVacpDataHandle('epidemiology_agg_ds', {
    schema: epiSchema,
    queryFn: (query) =>
      inspectBackendOrLocalData({
        backendBaseUrl: BACKEND_BASE_URL,
        authFetch,
        query,
        localRows: alerts.map((a) => ({
          pincode: a.pincode,
          condition: a.condition,
          detectedLanguage: 'aggregated',
          queryCount: Number(a.queryCount || 0),
        })),
        schema: epiSchema,
      }),
  });

  useVacpAction({
    id: 'alerts.set_filters',
    targetRef: 'alerts.filter.pincode',
    title: 'Set Alerts Pincode Filter',
    description: 'Update the monitored pincode filter and reload regional surge alerts.',
    risk: 'read',
    domAgentId: 'alerts.input.pincode',
    parametersSchema: {
      type: 'object',
      properties: { pincode: { type: 'string' } },
      required: ['pincode'],
    },
    handler: async ({ pincode: nextPin }) => {
      const clean = String(nextPin || '').trim();
      setPincode(clean);
      return { pincode: clean };
    },
  });

  useVacpAction({
    id: 'alerts.select_alert',
    targetRef: 'alerts.table.active',
    title: 'Select Surge Alert',
    description: 'Select an active surge alert by alertId or index to inspect recommended shelf medicines.',
    risk: 'read',
    enabled: alerts.length > 0,
    disabledReason: alerts.length === 0 ? 'No surge alerts loaded for current pincode' : null,
    parametersSchema: {
      type: 'object',
      properties: {
        alertId: { type: 'string' },
        index: { type: 'number' },
      },
    },
    handler: async ({ alertId, index } = {}) => {
      const matched =
        (alertId && alerts.find((a) => a.alertId === alertId || getAlertKey(a) === alertId)) ||
        (typeof index === 'number' && alerts[index]) ||
        alerts[0];
      if (!matched) return { selected: null };
      const key = matched.alertId || getAlertKey(matched);
      setSelectedAlertId(key);
      return {
        selectedAlertId: key,
        condition: matched.condition,
        recommendedMedicines: matched.recommendedMedicines || [],
      };
    },
  });

  useVacpAction({
    id: 'alerts.acknowledge',
    targetRef: 'alerts.table.active',
    title: 'Acknowledge Surge Alert',
    description: 'Mark an active outbreak surge alert as ACKNOWLEDGED with optional outcomeReason.',
    risk: 'write',
    idempotent: true,
    domAgentId: 'alerts.btn.acknowledge',
    enabled: alerts.some((a) => Boolean(a.alertId) && String(a.status || 'ACTIVE').toUpperCase() === 'ACTIVE'),
    disabledReason: 'No ACTIVE persisted alert available to acknowledge',
    parametersSchema: {
      type: 'object',
      properties: {
        alertId: { type: 'string' },
        outcomeReason: {
          type: 'string',
          enum: ['CONFIRMED_SHORTAGE', 'RESTOCKED', 'ALREADY_SUFFICIENT', 'FALSE_ALARM'],
        },
      },
      required: ['alertId'],
    },
    handler: async ({ alertId, outcomeReason }) => updateAlertStatus(alertId, 'ACKNOWLEDGED', outcomeReason),
  });

  useVacpAction({
    id: 'alerts.resolve',
    targetRef: 'alerts.table.active',
    title: 'Resolve Surge Alert',
    description: 'Mark a surge alert as RESOLVED with optional outcomeReason.',
    risk: 'write',
    idempotent: true,
    domAgentId: 'alerts.btn.resolve',
    enabled: alerts.some((a) => Boolean(a.alertId) && String(a.status || 'ACTIVE').toUpperCase() !== 'RESOLVED'),
    disabledReason: 'No unresolved persisted alert available to resolve',
    parametersSchema: {
      type: 'object',
      properties: {
        alertId: { type: 'string' },
        outcomeReason: {
          type: 'string',
          enum: ['CONFIRMED_SHORTAGE', 'RESTOCKED', 'ALREADY_SUFFICIENT', 'FALSE_ALARM'],
        },
      },
      required: ['alertId'],
    },
    handler: async ({ alertId, outcomeReason }) => updateAlertStatus(alertId, 'RESOLVED', outcomeReason),
  });

  const handleDemoPharmacist = async () => {
    setStatusError('');
    try {
      await demoLogin('pharmacist');
      setAuthPromptOpen(false);
    } catch (err) {
      setStatusError(err.message || 'Demo pharmacist login failed');
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <Header />

      {/* Live alert toast */}
      {latestSurgeToast && (
        <div
          role="status"
          className="slip-in fixed top-20 left-4 right-4 sm:left-auto sm:right-6 z-50 max-w-md bg-slate-900 border border-rose-400 text-white p-4 rounded-xl shadow-2xl shadow-black/50 flex items-start gap-3"
        >
          <div className="flex-1 min-w-0">
            <p className="font-display font-semibold text-base">
              New outbreak alert: <span className="capitalize">{latestSurgeToast.condition}</span>
            </p>
            <p className="text-sm mt-1 text-slate-300">
              Pincode {latestSurgeToast.pincode}. {latestSurgeToast.queryCount} people asked in the last 24 hours.
            </p>
            {latestSurgeToast.recommendedMedicines?.length > 0 && (
              <p className="text-sm text-slate-400 mt-1">
                Stock: {latestSurgeToast.recommendedMedicines.join(', ')}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => setLatestSurgeToast(null)}
            className="text-slate-400 hover:text-white p-1"
            aria-label="Dismiss notification"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <main className="flex-1 max-w-6xl w-full mx-auto px-5 sm:px-8 py-10">
        <div className="mb-10 flex flex-col lg:flex-row lg:items-end lg:justify-between gap-6">
          <div>
            <h1 className="text-3xl font-semibold text-white">Outbreak alerts</h1>
            <p className="text-slate-300 mt-2 max-w-[60ch] leading-relaxed">
              When 5 or more different people in a pincode ask about the same disease within 24 hours, an alert
              appears here with the medicines to stock.
            </p>
            <p className="mt-3 inline-flex items-center gap-2 text-sm text-slate-400">
              <span
                className={`w-2 h-2 rounded-full ${isConnected ? 'bg-blue-400' : 'bg-amber-400 animate-pulse'}`}
                aria-hidden="true"
              />
              {isConnected ? 'Live updates on' : 'Connecting to live updates'}
            </p>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div className="flex items-end gap-2">
              <div>
                <label htmlFor="alerts-pincode" className="block text-sm text-slate-300 mb-1">
                  Pincode
                </label>
                <input
                  id="alerts-pincode"
                  type="text"
                  inputMode="numeric"
                  value={pincode}
                  onChange={(e) => setPincode(e.target.value)}
                  data-agent-id="alerts.input.pincode"
                  data-agent-action="filter-pincode"
                  data-agent-risk="read"
                  data-agent-label="Monitored Pincode Filter"
                  placeholder="560001"
                  className="w-32 px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-white text-sm tabular-nums placeholder:text-slate-500 focus:border-blue-400 focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  fetchAlerts(pincode);
                  fetchPharmacyCount(pincode);
                }}
                data-agent-id="alerts.btn.refresh"
                data-agent-action="refresh-alerts"
                data-agent-risk="read"
                data-agent-label="Refresh Regional Alerts"
                className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-sm font-medium inline-flex items-center gap-2 transition"
              >
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
                Refresh
              </button>
            </div>

            <button
              type="button"
              onClick={simulateSurge}
              disabled={simulating}
              data-agent-id="alerts.btn.simulate-surge"
              data-agent-action="simulate-surge"
              data-agent-risk="write"
              data-agent-label="Trigger Dengue Outbreak Surge"
              className="px-3 py-2 rounded-lg border border-slate-600 hover:border-slate-400 text-slate-100 text-sm font-medium transition disabled:opacity-50"
            >
              {simulating ? 'Simulating…' : 'Simulate a dengue outbreak'}
            </button>
          </div>
        </div>

        {authPromptOpen && (
          <div className="mb-6 p-4 rounded-xl bg-slate-900 border border-amber-500/50 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <ShieldAlert className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <h2 className="text-base font-semibold text-white">Sign in as a pharmacist to update alerts</h2>
                <p className="text-sm text-slate-300 mt-0.5">
                  Only pharmacists can acknowledge or resolve an alert.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleDemoPharmacist}
                className="px-4 py-2 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-semibold text-sm transition"
              >
                Sign in as demo pharmacist
              </button>
              <button
                type="button"
                onClick={() => setAuthPromptOpen(false)}
                className="p-2 text-slate-400 hover:text-white"
                aria-label="Dismiss"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {statusError && (
          <div
            role="alert"
            className="mb-6 p-3.5 rounded-xl bg-slate-900 border border-rose-500/60 text-rose-200 text-sm flex items-center justify-between"
          >
            <span>{statusError}</span>
            <button type="button" onClick={() => setStatusError('')} className="text-rose-200 hover:text-white" aria-label="Dismiss">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_20rem] gap-10">
          {/* Alert slips */}
          <section aria-label="Active alerts" className="space-y-6">
            <h2 className="text-lg font-semibold text-white">
              {alerts.length === 1 ? '1 active alert' : `${alerts.length} active alerts`}
            </h2>

            {alerts.length === 0 && !loading && (
              <div className="p-8 border border-dashed border-slate-700 rounded-2xl">
                <h3 className="font-display text-lg font-semibold text-white">No alerts for pincode {pincode}</h3>
                <p className="text-slate-300 mt-2 max-w-[52ch] leading-relaxed">
                  Fewer than 5 people have asked about the same disease here in the last 24 hours. To see how an
                  alert looks, simulate a dengue outbreak.
                </p>
              </div>
            )}

            {alerts.map((alert, alertIdx) => {
              const key = getAlertKey(alert);
              const alertSlug = toAgentSlug(alert.alertId || `alert-${alertIdx}`);
              const alertStatus = String(alert.status || 'ACTIVE').toUpperCase();
              const isBusy = updatingAlertId === alert.alertId;
              const selectedReason = outcomeReasons[alert.alertId] ?? alert.outcomeReason ?? '';
              const isSelected = selectedAlertId === (alert.alertId || key);
              const isCritical = String(alert.severity || '').toUpperCase().startsWith('CRITICAL');
              return (
                <article
                  key={key}
                  onClick={() => setSelectedAlertId(alert.alertId || key)}
                  className={`slip-in slip-edge bg-slate-100 text-slate-900 rounded-t-2xl px-6 pt-6 pb-10 cursor-pointer border-2 transition-colors shadow-xl shadow-black/40 ${
                    isSelected ? 'border-blue-500' : 'border-transparent'
                  }`}
                >
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <h3 className="font-display text-2xl font-semibold text-slate-950 capitalize">
                        {alert.condition}
                      </h3>
                      <p className="text-sm text-slate-600 mt-0.5">
                        Pincode {alert.pincode}, last 24 hours
                      </p>
                    </div>
                    <div className="flex flex-wrap justify-end gap-1.5 shrink-0">
                      <span
                        className={`text-xs font-semibold px-2 py-1 rounded-md ${
                          isCritical ? 'bg-rose-200 text-rose-950' : 'bg-amber-200 text-amber-950'
                        }`}
                      >
                        {isCritical ? 'Critical' : 'Elevated'}
                      </span>
                      <span
                        className={`text-xs font-semibold px-2 py-1 rounded-md ${
                          alertStatus === 'RESOLVED'
                            ? 'bg-blue-200 text-blue-950'
                            : alertStatus === 'ACKNOWLEDGED'
                              ? 'bg-slate-300 text-slate-900'
                              : 'bg-white text-slate-800 border border-slate-400'
                        }`}
                      >
                        {alertStatus.charAt(0) + alertStatus.slice(1).toLowerCase()}
                      </span>
                    </div>
                  </div>

                  <div className="mt-5 border-y border-slate-300 py-4 flex items-baseline gap-3">
                    <span className="font-display text-4xl font-semibold text-slate-950 tabular-nums">
                      {alert.queryCount}
                    </span>
                    <span className="text-sm text-slate-600">different people asked</span>
                  </div>

                  <p className="mt-5 text-sm font-semibold text-slate-950">Medicines to stock</p>
                  <ul className="mt-2 grid sm:grid-cols-2 gap-x-6 gap-y-2">
                    {alert.recommendedMedicines?.map((med, i) => (
                      <li key={i} className="flex items-center gap-2.5 text-sm text-slate-800">
                        <span className="w-4 h-4 rounded-sm border border-slate-500 bg-white shrink-0" aria-hidden="true" />
                        {med}
                      </li>
                    ))}
                  </ul>

                  <div className="mt-6 flex flex-wrap items-center gap-2">
                    {alertStatus !== 'RESOLVED' && alert.alertId && (
                      <select
                        value={selectedReason}
                        onChange={(e) =>
                          setOutcomeReasons((prev) => ({
                            ...prev,
                            [alert.alertId]: e.target.value,
                          }))
                        }
                        onClick={(e) => e.stopPropagation()}
                        data-agent-id="alerts.select.outcome"
                        data-agent-entity-id={alertSlug}
                        data-agent-action="select-outcome-reason"
                        data-agent-risk="read"
                        data-agent-label="Alert Outcome Reason"
                        className="px-2.5 py-2 rounded-lg bg-white border border-slate-400 text-slate-900 text-sm focus:border-blue-600 focus:outline-none"
                        aria-label="Alert outcome reason"
                      >
                        {OUTCOME_REASON_OPTIONS.map((opt) => (
                          <option key={opt.value || 'none'} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    )}
                    {alertStatus !== 'ACKNOWLEDGED' && alertStatus !== 'RESOLVED' && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={(e) => {
                          e.stopPropagation();
                          updateAlertStatus(alert.alertId, 'ACKNOWLEDGED');
                        }}
                        data-agent-id="alerts.btn.acknowledge"
                        data-agent-entity-id={alertSlug}
                        data-agent-action="acknowledge-alert"
                        data-agent-risk="write"
                        data-agent-label="Acknowledge Surge Alert"
                        className="px-3 py-2 rounded-lg bg-white hover:bg-slate-50 border border-slate-500 text-slate-900 text-sm font-semibold transition disabled:opacity-50"
                      >
                        Acknowledge
                      </button>
                    )}
                    {alertStatus !== 'RESOLVED' && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={(e) => {
                          e.stopPropagation();
                          updateAlertStatus(alert.alertId, 'RESOLVED');
                        }}
                        data-agent-id="alerts.btn.resolve"
                        data-agent-entity-id={alertSlug}
                        data-agent-action="resolve-alert"
                        data-agent-risk="write"
                        data-agent-label="Resolve Surge Alert"
                        className="px-3 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold transition disabled:opacity-50"
                      >
                        Resolve
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </section>

          {/* Who is told */}
          <aside className="lg:pt-11">
            <h2 className="font-display text-lg font-semibold text-white">Who gets told</h2>
            <p className="text-slate-300 mt-2 leading-relaxed">
              Every registered pharmacy in pincode {pincode} sees a new alert on this page straight away and gets
              the same stock list by email.
            </p>
            <dl className="mt-5 divide-y divide-slate-800 border-y border-slate-800 text-sm">
              <div className="py-3 flex items-baseline justify-between gap-4">
                <dt className="text-slate-300">Registered pharmacies</dt>
                <dd className="font-semibold text-white tabular-nums">
                  {pharmacyCount === null ? '…' : pharmacyCount}
                </dd>
              </div>
              <div className="py-3 flex items-baseline justify-between gap-4">
                <dt className="text-slate-300">Page updates</dt>
                <dd className="font-semibold text-white">{isConnected ? 'Live' : 'Connecting'}</dd>
              </div>
              <div className="py-3 flex items-baseline justify-between gap-4">
                <dt className="text-slate-300">Email</dt>
                <dd className="font-semibold text-white">Sent with each new alert</dd>
              </div>
            </dl>
            <Link
              href="/pharmacy/inventory"
              className="mt-6 inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold transition"
            >
              <Package className="w-4 h-4" aria-hidden="true" />
              Check your stock
            </Link>
          </aside>
        </div>
      </main>
    </div>
  );
}
