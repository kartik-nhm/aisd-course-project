'use client';

import React, { useState, useEffect, useMemo, Suspense } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import {
  Activity,
  GitBranch,
  Play,
  History,
  Database,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  ShieldAlert,
  CheckCircle2,
  AlertTriangle,
  Cpu,
  X,
} from 'lucide-react';
import { useVacp } from '@/lib/vacp/VacpProvider';
import { computeSnapshotDiff } from '@/lib/vacp/schema';

function getRiskBadge(risk) {
  if (risk === 'clinical-sign') {
    return 'bg-rose-500/15 text-rose-300 border-rose-500/35';
  }
  if (risk === 'write') {
    return 'bg-amber-500/15 text-amber-300 border-amber-500/35';
  }
  return 'bg-cyan-500/15 text-cyan-300 border-cyan-500/35';
}

function VacpDebugOverlayInner() {
  const pathname = usePathname() || '/';
  const searchParams = useSearchParams();
  const vacp = useVacp();

  const [enabled, setEnabled] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [activeTab, setActiveTab] = useState('graph'); // 'graph' | 'state' | 'tester' | 'provenance'

  // Tester state
  const [testerMode, setTesterMode] = useState('action'); // 'action' | 'data'
  const [selectedActionId, setSelectedActionId] = useState('');
  const [selectedDataHandleId, setSelectedDataHandleId] = useState('');
  const [expectedSnapshotInput, setExpectedSnapshotInput] = useState('');
  const [confirmationNonceInput, setConfirmationNonceInput] = useState('');
  const [jsonPayloadInput, setJsonPayloadInput] = useState('{}');
  const [testerRunning, setTesterRunning] = useState(false);
  const [testerResult, setTesterResult] = useState(null);
  const [rollbackStatus, setRollbackStatus] = useState(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const queryFlag = searchParams?.get('vacp-debug') === '1';
    let lsFlag = false;
    try {
      lsFlag = window.localStorage.getItem('vacp_debug') === '1';
    } catch {
      lsFlag = false;
    }
    setEnabled(Boolean(queryFlag || lsFlag));
  }, [searchParams, pathname]);

  const capabilities = useMemo(
    () => vacp.getCapabilities({ includeDisabled: true }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [vacp.runtimeVersion, pathname]
  );

  const liveState = useMemo(
    () => vacp.getState(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [vacp.runtimeVersion, pathname]
  );

  const history = useMemo(
    () => vacp.getHistory(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [vacp.runtimeVersion, pathname]
  );

  const latestDiff = useMemo(() => {
    if (history.length < 2) return null;
    const prev = history[history.length - 2];
    const curr = history[history.length - 1];
    return {
      fromSnapshotId: prev.snapshotId,
      toSnapshotId: curr.snapshotId,
      diff: computeSnapshotDiff(prev, curr),
    };
  }, [history]);

  // Keep default selections valid as route changes
  useEffect(() => {
    if (capabilities.actions.length > 0 && !capabilities.actions.some((a) => a.id === selectedActionId)) {
      setSelectedActionId(capabilities.actions[0].id);
    } else if (capabilities.actions.length === 0) {
      setSelectedActionId('');
    }
    if (
      capabilities.dataHandles.length > 0 &&
      !capabilities.dataHandles.some((d) => d.dataHandleId === selectedDataHandleId)
    ) {
      setSelectedDataHandleId(capabilities.dataHandles[0].dataHandleId);
    } else if (capabilities.dataHandles.length === 0) {
      setSelectedDataHandleId('');
    }
  }, [capabilities.actions, capabilities.dataHandles, selectedActionId, selectedDataHandleId]);

  if (!enabled) return null;

  const handleRunTest = async (e) => {
    e.preventDefault();
    setTesterRunning(true);
    setTesterResult(null);
    try {
      let parsed = {};
      if (jsonPayloadInput.trim()) {
        parsed = JSON.parse(jsonPayloadInput);
      }
      if (testerMode === 'action') {
        const res = await vacp.executeInteraction({
          actionId: selectedActionId,
          params: parsed,
          ...(expectedSnapshotInput.trim() ? { expectedSnapshotId: expectedSnapshotInput.trim() } : {}),
          ...(confirmationNonceInput.trim() ? { confirmationNonce: confirmationNonceInput.trim() } : {}),
        });
        setTesterResult(res);
      } else {
        const res = await vacp.inspectData({
          dataHandleId: selectedDataHandleId,
          ...parsed,
        });
        setTesterResult(res);
      }
    } catch (err) {
      setTesterResult({
        ok: false,
        code: 'CLIENT_TESTER_ERROR',
        error: err?.message || 'Invalid JSON or execution failure',
      });
    } finally {
      setTesterRunning(false);
    }
  };

  const handleInspectSchema = () => {
    if (!selectedDataHandleId) return;
    setTesterResult(vacp.getSchema(selectedDataHandleId));
  };

  const handleRollback = (snapshotId) => {
    const res = vacp.rollbackToSnapshot(snapshotId);
    setRollbackStatus(res);
  };

  if (minimized) {
    return (
      <div className="fixed bottom-4 right-4 z-[80]">
        <button
          type="button"
          onClick={() => setMinimized(false)}
          className="px-3.5 py-2 rounded-xl bg-slate-950/95 hover:bg-slate-900 border border-blue-500/50 text-xs font-mono text-blue-300 shadow-2xl flex items-center gap-2 transition"
        >
          <Cpu className="w-4 h-4 text-blue-400" />
          <span>VACP Debug · {liveState.snapshotId}</span>
          <ChevronUp className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  }

  return (
    <aside
      aria-label="VACP Protocol Debug Overlay"
      className="fixed bottom-4 right-4 z-[80] w-[calc(100vw-2rem)] max-w-2xl bg-slate-950/95 backdrop-blur-md border border-slate-700/90 rounded-2xl shadow-2xl text-slate-100 flex flex-col overflow-hidden max-h-[78vh]"
    >
      {/* Top Bar */}
      <div className="px-4 py-2.5 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Cpu className="w-4 h-4 text-blue-400 shrink-0" />
          <span className="text-xs font-bold text-white truncate">VACP Runtime Inspector</span>
          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-blue-500/15 text-blue-300 border border-blue-500/30">
            {liveState.snapshotId}
          </span>
          <span className="text-[10px] font-mono text-slate-400 hidden sm:inline truncate">
            {capabilities.nodes.length}N · {capabilities.edges.length}E · {capabilities.actions.length}A
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setMinimized(true)}
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 transition"
            title="Minimize VACP Overlay"
          >
            <ChevronDown className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              try {
                window.localStorage.removeItem('vacp_debug');
              } catch {}
              setEnabled(false);
            }}
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-600/20 text-slate-300 hover:text-rose-300 transition"
            title="Close VACP Overlay"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="px-3 py-2 bg-slate-900/60 border-b border-slate-800 flex flex-wrap gap-1.5">
        {[
          { id: 'graph', label: 'Capability Graph', icon: GitBranch },
          { id: 'state', label: 'Live State Snapshot', icon: Activity },
          { id: 'tester', label: 'Action & Data Tester', icon: Play },
          { id: 'provenance', label: `Provenance (${history.length})`, icon: History },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1.5 transition ${
                active
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800'
              }`}
            >
              <Icon className="w-3 h-3" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4 text-xs">
        {/* TAB 1: CAPABILITY GRAPH */}
        {activeTab === 'graph' && (
          <div className="space-y-4">
            <div>
              <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">
                Semantic Nodes ({capabilities.nodes.length})
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {capabilities.nodes.map((node) => (
                  <div key={node.id} className="p-2.5 rounded-xl bg-slate-900 border border-slate-800">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[11px] text-white font-semibold truncate">{node.id}</span>
                      <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-cyan-300 border border-slate-700">
                        {node.kind}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400 mt-1 truncate">{node.title}</div>
                    {node.domAgentId && (
                      <div className="text-[10px] font-mono text-slate-500 mt-1 truncate">
                        dom: {node.domAgentId}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div>
              <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">
                Coordinated Edges ({capabilities.edges.length})
              </h4>
              {capabilities.edges.length === 0 ? (
                <div className="text-[11px] text-slate-500">No coordinated edges registered on this route.</div>
              ) : (
                <div className="space-y-1">
                  {capabilities.edges.map((edge, i) => (
                    <div
                      key={`${edge.from}-${edge.relation}-${edge.to}-${i}`}
                      className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 font-mono text-[11px] flex items-center gap-2 flex-wrap"
                    >
                      <span className="text-slate-200">{edge.from}</span>
                      <span className="px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-300 text-[10px]">
                        --{edge.relation}--&gt;
                      </span>
                      <span className="text-cyan-300">{edge.to}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-2">
                Action Catalog ({capabilities.actions.length})
              </h4>
              <div className="space-y-2">
                {capabilities.actions.map((act) => (
                  <div key={act.id} className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-[11px] text-white font-semibold">{act.id}</span>
                      <div className="flex items-center gap-1.5">
                        <span className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${getRiskBadge(act.risk)}`}>
                          {act.risk}
                        </span>
                        {act.executableByAgent === false && (
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/40">
                            executableByAgent: false
                          </span>
                        )}
                        <span
                          className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                            act.enabled
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                              : 'bg-slate-800 text-slate-400 border-slate-700'
                          }`}
                        >
                          {act.enabled ? 'ENABLED' : 'DISABLED'}
                        </span>
                      </div>
                    </div>
                    <div className="text-[11px] text-slate-400">{act.description || act.title}</div>
                    {!act.enabled && act.disabledReason && (
                      <div className="text-[11px] text-amber-300 flex items-center gap-1">
                        <AlertTriangle className="w-3 h-3 shrink-0" />
                        <span>{act.disabledReason}</span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: LIVE STATE SNAPSHOT */}
        {activeTab === 'state' && (
          <div className="space-y-3">
            <div className="p-3 rounded-xl bg-slate-900 border border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
              <span>
                Route: <strong className="text-white">{liveState.route}</strong>
              </span>
              <span>
                Role: <strong className="text-blue-300">{liveState.role}</strong>
              </span>
              <span>
                Version: <strong className="text-emerald-400">{liveState.version}</strong>
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
                <div className="text-[10px] uppercase font-bold text-slate-400 mb-1.5">Selections</div>
                <pre className="text-[11px] font-mono text-cyan-300 overflow-x-auto">
                  {JSON.stringify(liveState.selections, null, 2)}
                </pre>
              </div>
              <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
                <div className="text-[10px] uppercase font-bold text-slate-400 mb-1.5">Params</div>
                <pre className="text-[11px] font-mono text-blue-300 overflow-x-auto">
                  {JSON.stringify(liveState.params, null, 2)}
                </pre>
              </div>
              <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
                <div className="text-[10px] uppercase font-bold text-slate-400 mb-1.5">Summary Metrics</div>
                <pre className="text-[11px] font-mono text-emerald-300 overflow-x-auto">
                  {JSON.stringify(liveState.summaryMetrics, null, 2)}
                </pre>
              </div>
            </div>

            {latestDiff && (
              <div className="p-3 rounded-xl bg-slate-900 border border-slate-800">
                <div className="text-[10px] uppercase font-bold text-slate-400 mb-1.5">
                  Incremental Diff ({latestDiff.fromSnapshotId} → {latestDiff.toSnapshotId})
                </div>
                <pre className="text-[11px] font-mono text-amber-300 overflow-x-auto">
                  {JSON.stringify(latestDiff.diff, null, 2)}
                </pre>
              </div>
            )}
          </div>
        )}

        {/* TAB 3: ACTION & DATA TESTER */}
        {activeTab === 'tester' && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setTesterMode('action')}
                className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1.5 ${
                  testerMode === 'action'
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-900 border border-slate-800 text-slate-300'
                }`}
              >
                <Play className="w-3 h-3" />
                Execute Action (vacp_execute)
              </button>
              <button
                type="button"
                onClick={() => setTesterMode('data')}
                className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1.5 ${
                  testerMode === 'data'
                    ? 'bg-blue-600 text-white'
                    : 'bg-slate-900 border border-slate-800 text-slate-300'
                }`}
              >
                <Database className="w-3 h-3" />
                Inspect Data (vacp_inspect_data)
              </button>
            </div>

            <form onSubmit={handleRunTest} className="space-y-2.5 p-3 rounded-xl bg-slate-900 border border-slate-800">
              {testerMode === 'action' ? (
                <>
                  <div>
                    <label className="block text-[10px] uppercase text-slate-400 font-semibold mb-1">
                      Action ID
                    </label>
                    <select
                      value={selectedActionId}
                      onChange={(e) => setSelectedActionId(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-white font-mono text-xs"
                    >
                      {capabilities.actions.length === 0 && <option value="">No actions on route</option>}
                      {capabilities.actions.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.id} ({a.risk}{a.enabled ? '' : ', DISABLED'})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[10px] uppercase text-slate-400 font-semibold mb-1">
                        expectedSnapshotId (optional)
                      </label>
                      <input
                        type="text"
                        value={expectedSnapshotInput}
                        onChange={(e) => setExpectedSnapshotInput(e.target.value)}
                        placeholder={liveState.snapshotId}
                        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-white font-mono text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] uppercase text-slate-400 font-semibold mb-1">
                        confirmationNonce (for writes)
                      </label>
                      <input
                        type="text"
                        value={confirmationNonceInput}
                        onChange={(e) => setConfirmationNonceInput(e.target.value)}
                        placeholder="e.g. demo-nonce-1"
                        className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-white font-mono text-xs"
                      />
                    </div>
                  </div>
                </>
              ) : (
                <div className="flex flex-col sm:flex-row gap-2 sm:items-end">
                  <div className="flex-1">
                    <label className="block text-[10px] uppercase text-slate-400 font-semibold mb-1">
                      Data Handle ID
                    </label>
                    <select
                      value={selectedDataHandleId}
                      onChange={(e) => setSelectedDataHandleId(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-white font-mono text-xs"
                    >
                      {capabilities.dataHandles.length === 0 && <option value="">No data handles on route</option>}
                      {capabilities.dataHandles.map((d) => (
                        <option key={d.dataHandleId} value={d.dataHandleId}>
                          {d.dataHandleId} ({d.piiPolicy})
                        </option>
                      ))}
                    </select>
                  </div>
                  <button
                    type="button"
                    onClick={handleInspectSchema}
                    disabled={!selectedDataHandleId}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold border border-slate-700 disabled:opacity-50"
                  >
                    Get Schema
                  </button>
                </div>
              )}

              <div>
                <label className="block text-[10px] uppercase text-slate-400 font-semibold mb-1">
                  {testerMode === 'action' ? 'Params JSON' : 'Query JSON (filters, groupBy, aggregations, limit)'}
                </label>
                <textarea
                  rows={3}
                  value={jsonPayloadInput}
                  onChange={(e) => setJsonPayloadInput(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-100 font-mono text-[11px]"
                />
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={testerRunning || (testerMode === 'action' ? !selectedActionId : !selectedDataHandleId)}
                  className="px-4 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Play className="w-3 h-3" />
                  {testerRunning ? 'Running...' : 'Dispatch VACP Call'}
                </button>
              </div>
            </form>

            {testerResult && (
              <div
                className={`p-3 rounded-xl border ${
                  testerResult.ok
                    ? 'bg-emerald-500/10 border-emerald-500/30'
                    : 'bg-rose-500/10 border-rose-500/35'
                }`}
              >
                <div className="flex items-center justify-between mb-1.5">
                  <span className="font-bold text-[11px] flex items-center gap-1.5">
                    {testerResult.ok ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <ShieldAlert className="w-3.5 h-3.5 text-rose-400" />
                    )}
                    {testerResult.ok ? 'VACP Response (OK)' : `VACP Error: ${testerResult.code || testerResult.status}`}
                  </span>
                </div>
                <pre className="text-[11px] font-mono text-slate-200 overflow-x-auto max-h-48">
                  {JSON.stringify(testerResult, null, 2)}
                </pre>
              </div>
            )}
          </div>
        )}

        {/* TAB 4: PROVENANCE TRACE */}
        {activeTab === 'provenance' && (
          <div className="space-y-2.5">
            {rollbackStatus && (
              <div
                className={`p-2.5 rounded-xl border text-[11px] flex items-center justify-between ${
                  rollbackStatus.ok
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                    : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                }`}
              >
                <span>
                  {rollbackStatus.ok
                    ? `Rolled back to ${rollbackStatus.rolledBackTo} (new snapshot: ${rollbackStatus.snapshotId})`
                    : rollbackStatus.error}
                </span>
                <button type="button" onClick={() => setRollbackStatus(null)} className="text-slate-400 hover:text-white">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <div className="space-y-2">
              {[...history].reverse().map((snap, idx) => {
                const isLatest = idx === 0;
                return (
                  <div
                    key={`${snap.snapshotId}-${idx}`}
                    className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[11px] font-bold text-white">{snap.snapshotId}</span>
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-blue-300">
                          {snap.reason || 'update'}
                        </span>
                        {isLatest && (
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                            CURRENT
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-slate-400 font-mono mt-0.5 truncate">
                        {snap.route} · {snap.timestamp}
                      </div>
                    </div>

                    {!isLatest && (
                      <button
                        type="button"
                        onClick={() => handleRollback(snap.snapshotId)}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-blue-600 text-slate-200 hover:text-white text-[11px] font-semibold inline-flex items-center gap-1 shrink-0 transition"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Rollback
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}

export default function VacpDebugOverlay() {
  return (
    <Suspense fallback={null}>
      <VacpDebugOverlayInner />
    </Suspense>
  );
}
