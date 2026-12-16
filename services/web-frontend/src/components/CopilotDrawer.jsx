'use client';

import React, { useState, useRef, useEffect } from 'react';
import {
  Sparkles,
  X,
  Send,
  Square,
  Trash2,
  ShieldAlert,
  ShieldCheck,
  CheckCircle2,
  Loader2,
  AlertTriangle,
  Crosshair,
  Wrench,
  Cpu,
  Info,
} from 'lucide-react';
import { useCopilot } from '@/lib/copilot-context';
import { useAuth } from '@/lib/auth-context';

const ROLE_STARTERS = {
  patient: [
    'Prefill my symptoms: 3 days fever and headache in pincode 560001',
    'Help me select Dr. Priya for a consultation',
    'Load my longitudinal EHR records for phone 9876543210',
  ],
  doctor: [
    'Select the next waiting patient in the consultation queue',
    'Draft Paracetamol 650mg TDS and Cetirizine 10mg OD in Rx Composer',
    'Check allergy safety and guide me to sign the prescription',
  ],
  pharmacist: [
    'Filter regional outbreak alerts for pincode 560001',
    'Prefill restock modal for Paracetamol 650mg (+50 units)',
    'Summarize active surge stock deficits for my store',
  ],
  guest: [
    'Show what clinical or pharmacy tools are available on this page',
    'Help me navigate to AI Triage Chat or Consultation Studio',
    'Explain how clinical signing safety boundaries work',
  ],
};

function getRiskBadgeStyle(risk) {
  if (risk === 'clinical-sign') {
    return 'bg-rose-500/15 text-rose-300 border-rose-500/35';
  }
  if (risk === 'write') {
    return 'bg-amber-500/15 text-amber-300 border-amber-500/35';
  }
  return 'bg-cyan-500/15 text-cyan-300 border-cyan-500/35';
}

function ToolCallPill({ tc }) {
  const statusStyles = {
    running: 'bg-blue-500/15 border-blue-500/30 text-blue-300',
    completed: 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300',
    awaiting_confirmation: 'bg-amber-500/15 border-amber-500/30 text-amber-300',
    blocked: 'bg-rose-500/15 border-rose-500/35 text-rose-300',
    error: 'bg-rose-500/15 border-rose-500/30 text-rose-300',
  };
  const cls = statusStyles[tc.status] || statusStyles.running;

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg border text-[11px] font-mono ${cls}`}
    >
      {tc.status === 'running' && <Loader2 className="w-3 h-3 animate-spin shrink-0" />}
      {tc.status === 'completed' && <CheckCircle2 className="w-3 h-3 shrink-0" />}
      {tc.status === 'awaiting_confirmation' && <ShieldAlert className="w-3 h-3 shrink-0" />}
      {(tc.status === 'blocked' || tc.status === 'error') && (
        <AlertTriangle className="w-3 h-3 shrink-0" />
      )}
      <span className="truncate max-w-[180px]">{tc.name}</span>
      <span className="opacity-75 text-[10px]">· {tc.status}</span>
    </span>
  );
}

export default function CopilotDrawer() {
  const { user } = useAuth();
  const {
    isOpen,
    closeDrawer,
    messages,
    isStreaming,
    sendMessage,
    stopStreaming,
    clearConversation,
    pendingAction,
    confirmPendingAction,
    cancelPendingAction,
    setSpotlight,
    registeredTools,
    webMcpAvailable,
    currentRoute,
  } = useCopilot();

  const [input, setInput] = useState('');
  const [showTools, setShowTools] = useState(false);
  const messagesEndRef = useRef(null);
  const inputRef = useRef(null);

  const normalizedRole = String(user?.role || 'guest').toLowerCase();
  const roleKey = normalizedRole.includes('doctor')
    ? 'doctor'
    : normalizedRole.includes('pharmacist')
    ? 'pharmacist'
    : normalizedRole.includes('patient')
    ? 'patient'
    : 'guest';
  const starters = ROLE_STARTERS[roleKey] || ROLE_STARTERS.guest;

  useEffect(() => {
    if (isOpen) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      const t = setTimeout(() => inputRef.current?.focus(), 120);
      return () => clearTimeout(t);
    }
  }, [isOpen, messages.length, pendingAction]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        closeDrawer();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, closeDrawer]);

  if (!isOpen) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!input.trim() || isStreaming) return;
    const text = input;
    setInput('');
    await sendMessage(text);
  };

  const handleStarter = async (prompt) => {
    if (isStreaming) return;
    await sendMessage(prompt);
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Subtle Backdrop */}
      <div
        onClick={closeDrawer}
        className="fixed inset-0 bg-slate-950/60 backdrop-blur-[2px] transition-opacity"
        aria-hidden="true"
      />

      {/* Slide-Over Copilot Panel */}
      <aside
        role="dialog"
        aria-label="Smart Telehealth AI Copilot"
        className="relative z-10 w-full max-w-md h-full bg-slate-950 border-l border-slate-800 shadow-2xl flex flex-col text-slate-100"
      >
        {/* Header */}
        <div className="px-4 py-3.5 border-b border-slate-800 bg-slate-900/90 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-blue-600/20 border border-blue-500/35 flex items-center justify-center text-blue-400 shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h2 className="text-sm font-bold text-white truncate">Clinical AI Copilot</h2>
                <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-300 border border-blue-500/25">
                  {roleKey}
                </span>
                {webMcpAvailable && (
                  <span
                    className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/25"
                    title="Experimental navigator.modelContext detected"
                  >
                    WebMCP
                  </span>
                )}
              </div>
              <div className="text-[11px] text-slate-400 truncate font-mono">
                {currentRoute} · {registeredTools.length} UI tools
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setShowTools((prev) => !prev)}
              className={`p-1.5 rounded-lg border text-xs transition ${
                showTools
                  ? 'bg-blue-600/20 border-blue-500/40 text-blue-300'
                  : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
              }`}
              title="Toggle Registered UI Tools"
            >
              <Wrench className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={clearConversation}
              className="p-1.5 rounded-lg bg-slate-900 border border-slate-800 text-slate-400 hover:text-white transition"
              title="Clear Conversation"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={closeDrawer}
              className="p-1.5 rounded-lg bg-slate-900 border border-slate-800 text-slate-400 hover:text-white transition"
              aria-label="Close AI Copilot"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Registered Page Tools Inspector */}
        {showTools && (
          <div className="px-4 py-3 border-b border-slate-800 bg-slate-900/60 space-y-2 max-h-48 overflow-y-auto">
            <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
              <span className="flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5 text-cyan-400" />
                Grounded Page Tools ({registeredTools.length})
              </span>
              <span className="text-[10px] text-slate-500 font-mono">CopilotToolRegistry</span>
            </div>
            {registeredTools.length === 0 ? (
              <p className="text-[11px] text-slate-500">
                No page-specific UI tools registered on {currentRoute}.
              </p>
            ) : (
              <div className="space-y-1.5">
                {registeredTools.map((tool) => (
                  <div
                    key={tool.name}
                    className="p-2 rounded-xl bg-slate-950 border border-slate-800 flex items-start justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-mono text-[11px] text-white truncate">{tool.name}</div>
                      <div className="text-[10px] text-slate-400 truncate">{tool.description}</div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <span
                        className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${getRiskBadgeStyle(
                          tool.risk
                        )}`}
                      >
                        {tool.risk}
                      </span>
                      {tool.targetAgentId && (
                        <button
                          type="button"
                          onClick={() =>
                            setSpotlight(
                              tool.targetAgentId,
                              tool.targetEntityId || null,
                              `Tool Target: ${tool.name}`,
                              tool.risk,
                              4500
                            )
                          }
                          className="p-1 rounded bg-slate-900 hover:bg-slate-800 text-cyan-400 border border-slate-800"
                          title="Spotlight UI Element"
                        >
                          <Crosshair className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Privacy / Human-in-the-Loop Notice */}
        <div className="px-4 py-2 bg-slate-900/40 border-b border-slate-800/80 flex items-center gap-2 text-[11px] text-slate-400">
          <Info className="w-3.5 h-3.5 text-blue-400 shrink-0" />
          <span className="truncate">
            Writes require confirmation · Clinical signing always requires direct click.
          </span>
        </div>

        {/* Message Feed */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {messages.length === 0 && (
            <div className="space-y-4 pt-2">
              <div className="p-4 rounded-2xl bg-slate-900/90 border border-slate-800 space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-white">
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  <span>Grounded Workflow Assistant</span>
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Ask me to inspect records, prefill forms, filter regional alerts, or draft Rx items. Every state-changing write asks for your confirmation first.
                </p>
              </div>

              <div className="space-y-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Quick {roleKey} starters
                </div>
                <div className="space-y-1.5">
                  {starters.map((prompt, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => handleStarter(prompt)}
                      className="w-full text-left px-3 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800/90 border border-slate-800 hover:border-blue-500/40 text-xs text-slate-200 transition"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {messages.map((msg) => {
            const isUser = msg.role === 'user';
            return (
              <div
                key={msg.id}
                className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[90%] rounded-2xl px-3.5 py-2.5 text-xs leading-relaxed ${
                    isUser
                      ? 'bg-blue-600 text-white rounded-tr-sm shadow-sm shadow-blue-600/20'
                      : msg.error
                      ? 'bg-rose-500/10 border border-rose-500/30 text-rose-200 rounded-tl-sm'
                      : 'bg-slate-900 border border-slate-800 text-slate-200 rounded-tl-sm'
                  }`}
                >
                  {msg.toolCalls && msg.toolCalls.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mb-2">
                      {msg.toolCalls.map((tc) => (
                        <ToolCallPill key={tc.id} tc={tc} />
                      ))}
                    </div>
                  )}

                  <div className="whitespace-pre-wrap break-words">
                    {msg.content ||
                      (msg.streaming ? (
                        <span className="inline-flex items-center gap-1.5 text-slate-400">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-400" />
                          Thinking &amp; checking tools...
                        </span>
                      ) : null)}
                  </div>
                </div>
                <span className="mt-1 text-[10px] font-mono text-slate-500 px-1">
                  {msg.timestamp}
                </span>
              </div>
            );
          })}

          <div ref={messagesEndRef} />
        </div>

        {/* Human Confirmation Gate Card */}
        {pendingAction && (
          <div
            role="alertdialog"
            aria-label="Human Confirmation Required"
            className={`mx-4 mb-3 p-4 rounded-2xl border shadow-xl space-y-3 ${
              pendingAction.risk === 'clinical-sign'
                ? 'bg-rose-950/70 border-rose-500/50'
                : 'bg-slate-900 border-amber-500/50'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2">
                <ShieldAlert
                  className={`w-4 h-4 shrink-0 mt-0.5 ${
                    pendingAction.risk === 'clinical-sign' ? 'text-rose-400' : 'text-amber-400'
                  }`}
                />
                <div>
                  <div className="text-xs font-bold text-white">
                    {pendingAction.risk === 'clinical-sign'
                      ? 'Clinical Signing Safety Boundary'
                      : 'Human Confirmation Required'}
                  </div>
                  <div className="text-[11px] font-mono text-slate-300 mt-0.5">
                    {pendingAction.action || pendingAction.toolName}
                  </div>
                </div>
              </div>
              <span
                className={`text-[10px] font-mono font-bold uppercase px-2 py-0.5 rounded border shrink-0 ${getRiskBadgeStyle(
                  pendingAction.risk
                )}`}
              >
                {pendingAction.risk}
              </span>
            </div>

            {pendingAction.description && (
              <p className="text-xs text-slate-300 leading-relaxed">
                {pendingAction.description}
              </p>
            )}

            {pendingAction.params && Object.keys(pendingAction.params).length > 0 && (
              <pre className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 text-[11px] font-mono text-slate-300 overflow-x-auto max-h-28">
                {JSON.stringify(pendingAction.params, null, 2)}
              </pre>
            )}

            {pendingAction.risk === 'clinical-sign' ? (
              <div className="space-y-2">
                <p className="text-[11px] text-rose-200 leading-relaxed">
                  AI Copilot never auto-signs prescriptions. Please review the medications, allergy checks, and Schedule X status, then click{' '}
                  <strong>&quot;Sign &amp; Issue Prescription (PDF)&quot;</strong> directly.
                </p>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={cancelPendingAction}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition"
                  >
                    Dismiss
                  </button>
                  <button
                    type="button"
                    onClick={confirmPendingAction}
                    className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition"
                  >
                    <Crosshair className="w-3.5 h-3.5" />
                    Spotlight Sign Button
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={cancelPendingAction}
                  className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={confirmPendingAction}
                  className="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Confirm &amp; Execute
                </button>
              </div>
            )}
          </div>
        )}

        {/* Composer */}
        <div className="p-3.5 border-t border-slate-800 bg-slate-900/80">
          <form onSubmit={handleSubmit} className="flex items-center gap-2">
            <input
              ref={inputRef}
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={isStreaming}
              placeholder="Ask AI Copilot or trigger a page workflow…"
              className="flex-1 bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500 disabled:opacity-60 transition"
            />
            {isStreaming ? (
              <button
                type="button"
                onClick={stopStreaming}
                className="px-3 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 transition"
                title="Stop generating"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                <span>Stop</span>
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim()}
                className="p-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white transition shrink-0 shadow-sm shadow-blue-600/30"
                aria-label="Send Copilot Prompt"
              >
                <Send className="w-4 h-4" />
              </button>
            )}
          </form>
        </div>
      </aside>
    </div>
  );
}
