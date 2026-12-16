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
import {
  AlertTriangle,
  Pill,
  RefreshCw,
  MapPin,
  Flame,
  CheckCircle2,
  Clock,
  Zap,
  Building2,
  Package,
  X,
  ShieldAlert,
} from 'lucide-react';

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
  { value: '', label: 'Outcome Reason (Optional)' },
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
      const res = await fetch(`${BACKEND_BASE_URL}/api/pharmacy/alerts?pincode=${encodeURIComponent(pin)}`);
      const data = await res.json();
      if (data?.alerts) {
        setAlerts(dedupeAlerts(data.alerts));
      }
    } catch (err) {
      console.error('Failed to fetch alerts:', err);
    } finally {
      setLoading(false);
    }
  }, []);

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
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans">
      <Header />

      {/* Mobile-Safe Dismissible Toast Notification */}
      {latestSurgeToast && (
        <div className="fixed top-20 left-4 right-4 sm:left-auto sm:right-6 z-50 max-w-md bg-rose-600 border border-rose-400 text-white p-4 rounded-2xl shadow-2xl flex items-start gap-3">
          <Flame className="w-6 h-6 shrink-0 text-amber-300 mt-0.5" />
          <div className="flex-1 min-w-0">
            <div className="font-bold text-sm flex items-center justify-between gap-2">
              <span className="truncate">SURGE DETECTED · PIN {latestSurgeToast.pincode}</span>
              <span className="text-[10px] bg-rose-800 px-2 py-0.5 rounded-full uppercase font-mono shrink-0">
                Live STOMP
              </span>
            </div>
            <p className="text-xs mt-1 text-rose-100">
              Condition: <strong className="capitalize">{latestSurgeToast.condition}</strong> &bull;{' '}
              {latestSurgeToast.queryCount} queries in 24h.
            </p>
            {latestSurgeToast.recommendedMedicines?.length > 0 && (
              <p className="text-[11px] text-rose-200 mt-1">
                Recommended: {latestSurgeToast.recommendedMedicines.join(', ')}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => setLatestSurgeToast(null)}
            className="text-rose-200 hover:text-white p-1"
            aria-label="Dismiss notification"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 py-8">
        {/* Top Header */}
        <div className="mb-8 flex flex-col md:flex-row md:items-end md:justify-between gap-4 border-b border-slate-800 pb-6">
          <div>
            <div className="flex items-center gap-2 mb-2">
              <div
                className={`flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full ${
                  isConnected
                    ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                    : 'bg-amber-500/10 text-amber-400 border border-amber-500/20'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full ${
                    isConnected ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'
                  }`}
                />
                <span>{isConnected ? 'STOMP WebSocket Connected' : 'Connecting STOMP...'}</span>
              </div>
            </div>
            <h1 className="text-2xl font-bold text-white tracking-tight">
              Regional Pharmacy Surge Surveillance
            </h1>
            <p className="text-sm text-slate-400 mt-1 max-w-2xl leading-relaxed">
              Proactive disease outbreak detection aggregated from multilingual patient consultations and regional query surveillance.
            </p>
          </div>

          {/* Region Filter & Actions */}
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2 bg-slate-900 p-2 rounded-xl border border-slate-800">
              <MapPin className="w-4 h-4 text-rose-400 ml-1" />
              <div className="flex flex-col">
                <label className="text-[9px] uppercase font-bold text-slate-400 tracking-wider">
                  Monitored Pincode
                </label>
                <input
                  type="text"
                  value={pincode}
                  onChange={(e) => setPincode(e.target.value)}
                  data-agent-id="alerts.input.pincode"
                  data-agent-action="filter-pincode"
                  data-agent-risk="read"
                  data-agent-label="Monitored Pincode Filter"
                  placeholder="e.g. 560001"
                  className="bg-transparent border-none text-white text-xs font-semibold focus:outline-none w-24"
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
                className="p-1.5 bg-slate-800 hover:bg-slate-700 rounded-lg text-white transition flex items-center justify-center"
                title="Refresh"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>

            <Link
              href="/pharmacy/inventory"
              className="px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-200 font-semibold text-xs flex items-center gap-2 transition"
            >
              <Package className="w-3.5 h-3.5 text-amber-400" />
              Shelf Inventory
            </Link>

            <button
              type="button"
              onClick={simulateSurge}
              disabled={simulating}
              data-agent-id="alerts.btn.simulate-surge"
              data-agent-action="simulate-surge"
              data-agent-risk="write"
              data-agent-label="Trigger Dengue Outbreak Surge"
              className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-rose-600 to-red-600 hover:from-rose-500 hover:to-red-500 text-white font-bold text-xs shadow-lg shadow-rose-600/20 flex items-center gap-2 transition disabled:opacity-50"
            >
              <Zap className="w-3.5 h-3.5" />
              {simulating ? 'Simulating...' : 'Trigger Dengue Outbreak Surge'}
            </button>
          </div>
        </div>

        {/* Auth Prompt Banner for Alert Acknowledge/Resolve */}
        {authPromptOpen && (
          <div className="mb-6 p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <ShieldAlert className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-sm font-bold text-amber-200">
                  Pharmacist Sign-In Required to Acknowledge or Resolve Alerts
                </h2>
                <p className="text-xs text-amber-300/80 mt-0.5">
                  Sign in as Demo Pharmacist (Apollo) to manage surge alert status transitions.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleDemoPharmacist}
                className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs transition"
              >
                Sign in as Demo Pharmacist (Apollo)
              </button>
              <button
                type="button"
                onClick={() => setAuthPromptOpen(false)}
                className="p-2 text-amber-300 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {statusError && (
          <div className="mb-6 p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center justify-between">
            <span>{statusError}</span>
            <button type="button" onClick={() => setStatusError('')} className="text-rose-300 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Main Content Area */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* Left Column: Active Alerts Feed */}
          <div className="lg:col-span-2 space-y-4">
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-sm font-bold text-slate-200 flex items-center gap-2">
                <Flame className="w-4 h-4 text-amber-400" />
                Active Regional Surge Advisories ({alerts.length})
              </h2>
              <span className="text-xs text-slate-400 font-mono">Threshold X = 5 Queries</span>
            </div>

            {alerts.length === 0 && !loading && (
              <div className="p-12 text-center bg-slate-900 border border-slate-800 rounded-2xl">
                <CheckCircle2 className="w-10 h-10 text-emerald-400 mx-auto mb-3 opacity-60" />
                <h3 className="text-sm font-semibold text-slate-300">
                  No Outbreak Surges in Pincode {pincode}
                </h3>
                <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
                  Query logs for this region are below the emergency threshold. Click{' '}
                  <strong>&quot;Trigger Dengue Outbreak Surge&quot;</strong> above to simulate.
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
              return (
                <div
                  key={key}
                  onClick={() => setSelectedAlertId(alert.alertId || key)}
                  className={`bg-slate-900 border rounded-2xl p-5 shadow-lg relative overflow-hidden cursor-pointer transition ${
                    isSelected ? 'border-cyan-400 ring-1 ring-cyan-400/40' : 'border-rose-500/30'
                  }`}
                >
                  <div className="absolute top-0 left-0 right-0 h-1 bg-gradient-to-r from-rose-500 via-amber-500 to-red-600" />
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-rose-500/20 border border-rose-500/30 flex items-center justify-center text-rose-400">
                        <AlertTriangle className="w-5 h-5" />
                      </div>
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-white capitalize">
                            {alert.condition} Outbreak Surge
                          </span>
                          <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-rose-500/20 text-rose-400 border border-rose-500/30">
                            {alert.severity || 'ELEVATED_SURGE'}
                          </span>
                          <span
                            className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded border ${getStatusBadge(
                              alertStatus
                            )}`}
                          >
                            {alertStatus}
                          </span>
                        </div>
                        <div className="text-xs text-slate-400 mt-0.5 flex items-center gap-2">
                          <Clock className="w-3 h-3" />
                          <span>Detected in last 24h &bull; Region: {alert.pincode}</span>
                        </div>
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <span className="text-2xl font-black text-rose-400 font-mono">
                        {alert.queryCount}
                      </span>
                      <span className="text-[10px] text-slate-400 block font-mono">queries in 24h</span>
                    </div>
                  </div>

                  {/* Recommended Restock Inventory Checklist */}
                  <div className="mt-4 pt-3 border-t border-slate-800 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                    <div>
                      <div className="text-xs font-semibold text-slate-300 mb-2 flex items-center gap-1.5">
                        <Pill className="w-3.5 h-3.5 text-blue-400" />
                        Recommended Pharmacy Shelf Stock Checklist:
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {alert.recommendedMedicines?.map((med, i) => (
                          <span
                            key={i}
                            className="text-xs px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-slate-300"
                          >
                            {med}
                          </span>
                        ))}
                      </div>
                    </div>

                    {/* Acknowledge & Resolve Actions */}
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {alertStatus !== 'RESOLVED' && alert.alertId && (
                        <select
                          value={selectedReason}
                          onChange={(e) =>
                            setOutcomeReasons((prev) => ({
                              ...prev,
                              [alert.alertId]: e.target.value,
                            }))
                          }
                          data-agent-id="alerts.select.outcome"
                          data-agent-entity-id={alertSlug}
                          data-agent-action="select-outcome-reason"
                          data-agent-risk="read"
                          data-agent-label="Alert Outcome Reason"
                          className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-300 text-[11px] focus:outline-none focus:border-blue-500"
                          aria-label="Alert outcome reason"
                        >
                          {OUTCOME_REASON_OPTIONS.map((opt) => (
                            <option key={opt.value || 'none'} value={opt.value} className="bg-slate-900">
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      )}
                      {alertStatus !== 'ACKNOWLEDGED' && alertStatus !== 'RESOLVED' && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => updateAlertStatus(alert.alertId, 'ACKNOWLEDGED')}
                          data-agent-id="alerts.btn.acknowledge"
                          data-agent-entity-id={alertSlug}
                          data-agent-action="acknowledge-alert"
                          data-agent-risk="write"
                          data-agent-label="Acknowledge Surge Alert"
                          className="px-3 py-1.5 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 text-xs font-semibold transition disabled:opacity-50"
                        >
                          Acknowledge
                        </button>
                      )}
                      {alertStatus !== 'RESOLVED' && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => updateAlertStatus(alert.alertId, 'RESOLVED')}
                          data-agent-id="alerts.btn.resolve"
                          data-agent-entity-id={alertSlug}
                          data-agent-action="resolve-alert"
                          data-agent-risk="write"
                          data-agent-label="Resolve Surge Alert"
                          className="px-3 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-xs font-semibold transition disabled:opacity-50"
                        >
                          Resolve
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Right Column: Pharmacy Inventory & Dispatch Stats */}
          <div className="space-y-6">
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5">
              <h3 className="text-sm font-bold text-white mb-3 flex items-center gap-2">
                <Building2 className="w-4 h-4 text-blue-400" />
                Regional Supply Network Status
              </h3>
              <p className="text-xs text-slate-400 leading-relaxed mb-4">
                When a condition exceeds threshold X, the system queries registered pharmacies in pincode{' '}
                {pincode} and dispatches restock advisories via Resend API and live STOMP topic push.
              </p>

              <div className="space-y-2.5 text-xs text-slate-300">
                <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between">
                  <span>Registered Pharmacies ({pincode}):</span>
                  <span className="font-mono font-bold text-emerald-400">
                    {pharmacyCount === null
                      ? '...'
                      : `${pharmacyCount} ${pharmacyCount === 1 ? 'Store' : 'Stores'}`}
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between gap-2">
                  <span>STOMP Push Topic:</span>
                  <span className="font-mono text-blue-400 text-[11px] truncate">
                    /topic/pharmacy/alerts/{pincode}
                  </span>
                </div>
                <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between">
                  <span>Email Advisory Protocol:</span>
                  <span className="font-mono text-purple-400 text-[11px]">Resend Transactional</span>
                </div>
              </div>

              <Link
                href="/pharmacy/inventory"
                className="mt-4 w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center justify-center gap-2 transition"
              >
                <Package className="w-4 h-4" />
                Manage Shelf Inventory & Deficits
              </Link>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
