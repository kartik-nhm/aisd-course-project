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
    'Fill in my symptoms: fever and headache for 3 days',
    'Help me choose an available doctor for a consultation',
    'Show my health records',
  ],
  doctor: [
    'Open the next waiting patient',
    'Write a prescription for Paracetamol 650mg and Cetirizine 10mg',
    'Check for allergies and help me sign the prescription',
  ],
  pharmacist: [
    'Show health alerts for pincode 560001',
    'Add 50 more Paracetamol 650mg to my stock',
    'Which medicines am I running low on?',
  ],
  guest: [
    'What can you help me with on this page?',
    'Take me to the health chat or video visit',
    'How do you keep prescriptions safe?',
  ],
};

/** Turns **bold** into real bold text (built from React elements, never raw HTML). */
function renderInline(text, keyPrefix) {
  const parts = String(text).split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, i) =>
    /^\*\*[^*]+\*\*$/.test(part) ? (
      <strong key={`${keyPrefix}-${i}`} className="font-bold">{part.slice(2, -2)}</strong>
    ) : (
      <React.Fragment key={`${keyPrefix}-${i}`}>{part}</React.Fragment>
    )
  );
}

/** Shows the assistant's plain-text answers as paragraphs, bullet lists and numbered lists. */
function RichText({ text }) {
  const lines = String(text || '').split(/\r?\n/);
  const blocks = [];
  let list = null;
  const flush = () => {
    if (list) { blocks.push(list); list = null; }
  };
  lines.forEach((raw, idx) => {
    const line = raw.trimEnd();
    const bullet = line.match(/^\s*(?:[-*•])\s+(.*)$/);
    const numbered = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
    if (bullet || numbered) {
      const ordered = Boolean(numbered);
      if (!list || list.ordered !== ordered) { flush(); list = { type: 'list', ordered, items: [] }; }
      list.items.push((bullet || numbered)[bullet ? 1 : 2]);
      return;
    }
    flush();
    if (line.trim() === '') return;
    blocks.push({ type: 'p', text: line, key: idx });
  });
  flush();

  return (
    <div className="space-y-3">
      {blocks.map((b, i) =>
        b.type === 'p' ? (
          <p key={i}>{renderInline(b.text, `p${i}`)}</p>
        ) : b.ordered ? (
          <ol key={i} className="list-decimal pl-6 space-y-2">
            {b.items.map((it, j) => <li key={j}>{renderInline(it, `o${i}-${j}`)}</li>)}
          </ol>
        ) : (
          <ul key={i} className="list-disc pl-6 space-y-2">
            {b.items.map((it, j) => <li key={j}>{renderInline(it, `u${i}-${j}`)}</li>)}
          </ul>
        )
      )}
    </div>
  );
}

function getRiskBadgeStyle(risk) {
  if (risk === 'clinical-sign') {
    return 'bg-red-50 text-red-900 border-red-300';
  }
  if (risk === 'write') {
    return 'bg-amber-50 text-amber-900 border-amber-300';
  }
  return 'bg-slate-100 text-slate-800 border-slate-300';
}

function ToolCallPill({ tc }) {
  const statusStyles = {
    running: 'bg-blue-50 border-blue-200 text-blue-900',
    completed: 'bg-emerald-50 border-emerald-300 text-emerald-900',
    awaiting_confirmation: 'bg-amber-50 border-amber-300 text-amber-900',
    blocked: 'bg-red-50 border-red-300 text-red-900',
    error: 'bg-red-50 border-red-300 text-red-900',
  };
  const cls = statusStyles[tc.status] || statusStyles.running;

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-sm ${cls}`}
    >
      {tc.status === 'running' && <Loader2 className="w-4 h-4 animate-spin shrink-0" />}
      {tc.status === 'completed' && <CheckCircle2 className="w-4 h-4 shrink-0" />}
      {tc.status === 'awaiting_confirmation' && <ShieldAlert className="w-4 h-4 shrink-0" />}
      {(tc.status === 'blocked' || tc.status === 'error') && (
        <AlertTriangle className="w-4 h-4 shrink-0" />
      )}
      <span className="truncate max-w-[180px]">{tc.name}</span>
      <span className="text-sm">· {tc.status}</span>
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
      {/* Backdrop */}
      <div
        onClick={closeDrawer}
        className="fixed inset-0 bg-slate-900/40"
        aria-hidden="true"
      />

      {/* Slide-Over Copilot Panel */}
      <aside
        role="dialog"
        aria-label="Smart Telehealth AI Copilot"
        className="relative z-10 w-full max-w-lg h-full bg-white border-l border-slate-200 shadow-2xl flex flex-col text-slate-900"
      >
        {/* Header */}
        <div className="px-4 py-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-xl bg-blue-50 border border-blue-200 flex items-center justify-center text-blue-700 shrink-0">
              <Sparkles className="w-6 h-6" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-xl font-bold text-slate-900">Health Assistant</h2>
                <span className="text-sm font-semibold capitalize px-2 py-0.5 rounded bg-blue-50 text-blue-900 border border-blue-200">
                  {roleKey}
                </span>
                {webMcpAvailable && (
                  <span
                    className="text-sm px-2 py-0.5 rounded bg-slate-100 text-slate-800 border border-slate-300"
                    title="Experimental navigator.modelContext detected"
                  >
                    WebMCP
                  </span>
                )}
              </div>
              <div className="text-sm text-slate-700 truncate">
                {currentRoute} · {registeredTools.length} page actions
              </div>
            </div>
          </div>
        </div>

        <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowTools((prev) => !prev)}
            aria-expanded={showTools}
            className={`min-h-12 px-4 rounded-xl border text-lg font-semibold inline-flex items-center gap-2 ${
              showTools
                ? 'bg-blue-50 border-blue-300 text-blue-900'
                : 'bg-white border-slate-300 text-slate-900 hover:bg-slate-100'
            }`}
            title="Show what the assistant can do on this page"
          >
            <Wrench className="w-5 h-5" aria-hidden="true" />
            What I can do
          </button>
          <button
            type="button"
            onClick={clearConversation}
            className="min-h-12 px-4 rounded-xl bg-white border border-slate-300 text-slate-900 hover:bg-slate-100 text-lg font-semibold inline-flex items-center gap-2"
            title="Clear Conversation"
          >
            <Trash2 className="w-5 h-5" aria-hidden="true" />
            Clear chat
          </button>
          <button
            type="button"
            onClick={closeDrawer}
            className="min-h-12 px-4 rounded-xl bg-white border border-slate-300 text-slate-900 hover:bg-slate-100 text-lg font-semibold inline-flex items-center gap-2 ml-auto"
            aria-label="Close AI Copilot"
          >
            <X className="w-5 h-5" aria-hidden="true" />
            Close
          </button>
        </div>

        {/* Registered Page Tools Inspector */}
        {showTools && (
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 space-y-2 max-h-56 overflow-y-auto">
            <div className="flex items-center justify-between text-base font-semibold text-slate-900">
              <span className="flex items-center gap-2">
                <Cpu className="w-5 h-5 text-blue-700" aria-hidden="true" />
                Things I can do here ({registeredTools.length})
              </span>
            </div>
            {registeredTools.length === 0 ? (
              <p className="text-base text-slate-700">
                Nothing special on this page yet. You can still ask me questions.
              </p>
            ) : (
              <div className="space-y-2">
                {registeredTools.map((tool) => (
                  <div
                    key={tool.name}
                    className="p-3 rounded-xl bg-white border border-slate-200 flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-base font-semibold text-slate-900 truncate">{tool.name}</div>
                      <div className="text-sm text-slate-700 truncate">{tool.description}</div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className={`text-sm px-2 py-0.5 rounded border ${getRiskBadgeStyle(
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
                          className="min-h-12 px-3 rounded-lg bg-white hover:bg-slate-100 text-blue-800 border border-slate-300 text-base font-semibold inline-flex items-center gap-1.5"
                          title="Spotlight UI Element"
                        >
                          <Crosshair className="w-5 h-5" aria-hidden="true" />
                          Show me
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Safety notice */}
        <div className="px-4 py-3 bg-emerald-50 border-b border-emerald-300 flex items-start gap-2 text-base text-emerald-900">
          <Info className="w-5 h-5 text-emerald-800 shrink-0 mt-0.5" aria-hidden="true" />
          <span>
            I always ask before making changes. Only you can sign a prescription.
          </span>
        </div>

        {/* Message Feed */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {messages.length === 0 && (
            <div className="space-y-4 pt-2">
              <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
                <div className="flex items-center gap-2 text-lg font-bold text-slate-900">
                  <ShieldCheck className="w-6 h-6 text-emerald-700" aria-hidden="true" />
                  <span>Hello! I am here to help.</span>
                </div>
                <p className="text-base text-slate-700">
                  I can find your records, fill in forms, show health alerts, and help write prescriptions. I will ask you before I change anything.
                </p>
              </div>

              <div className="space-y-2">
                <div className="text-base font-semibold text-slate-900">
                  Tap a question to start
                </div>
                <div className="space-y-2">
                  {starters.map((prompt, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => handleStarter(prompt)}
                      className="w-full text-left min-h-12 px-4 py-3 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-lg text-slate-900"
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
                  className={`max-w-[92%] rounded-2xl px-4 py-3 text-lg ${
                    isUser
                      ? 'bg-blue-700 text-white rounded-tr-sm'
                      : msg.error
                      ? 'bg-red-50 border border-red-300 text-red-900 rounded-tl-sm'
                      : 'bg-slate-100 border border-slate-200 text-slate-900 rounded-tl-sm'
                  }`}
                >
                  {msg.toolCalls && msg.toolCalls.length > 0 && (
                    <div className="flex flex-wrap gap-2 mb-2">
                      {msg.toolCalls.map((tc) => (
                        <ToolCallPill key={tc.id} tc={tc} />
                      ))}
                    </div>
                  )}

                  <div className="break-words">
                    {msg.content ? (
                      isUser ? <span className="whitespace-pre-wrap">{msg.content}</span> : <RichText text={msg.content} />
                    ) : null}
                    {!msg.content &&
                      (msg.streaming ? (
                        <span className="inline-flex items-center gap-2 text-slate-700">
                          <Loader2 className="w-5 h-5 animate-spin text-blue-700" aria-hidden="true" />
                          Thinking...
                        </span>
                      ) : null)}
                  </div>
                </div>
                <span className="mt-1 text-sm text-slate-700 px-1">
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
            className={`mx-4 mb-3 p-4 rounded-2xl border-2 space-y-3 ${
              pendingAction.risk === 'clinical-sign'
                ? 'bg-red-50 border-red-300'
                : 'bg-amber-50 border-amber-300'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2">
                <ShieldAlert
                  className={`w-6 h-6 shrink-0 mt-0.5 ${
                    pendingAction.risk === 'clinical-sign' ? 'text-red-700' : 'text-amber-800'
                  }`}
                  aria-hidden="true"
                />
                <div>
                  <div className="text-lg font-bold text-slate-900">
                    {pendingAction.risk === 'clinical-sign'
                      ? 'Only you can sign this'
                      : 'Please confirm'}
                  </div>
                  <div className="text-base text-slate-800 mt-0.5">
                    {pendingAction.action || pendingAction.toolName}
                  </div>
                </div>
              </div>
              <span
                className={`text-sm font-bold px-2 py-0.5 rounded border shrink-0 ${getRiskBadgeStyle(
                  pendingAction.risk
                )}`}
              >
                {pendingAction.risk}
              </span>
            </div>

            {pendingAction.description && (
              <p className="text-base text-slate-800">
                {pendingAction.description}
              </p>
            )}

            {pendingAction.params && Object.keys(pendingAction.params).length > 0 && (
              <pre className="p-3 rounded-xl bg-white border border-slate-300 text-sm text-slate-800 overflow-x-auto max-h-28">
                {JSON.stringify(pendingAction.params, null, 2)}
              </pre>
            )}

            {pendingAction.risk === 'clinical-sign' ? (
              <div className="space-y-3">
                <p className="text-base text-red-900">
                  The assistant never signs prescriptions for you. Please check the medicines and allergy results, then press{' '}
                  <strong>&quot;Sign &amp; Issue Prescription (PDF)&quot;</strong> yourself.
                </p>
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={cancelPendingAction}
                    className="min-h-12 px-5 text-lg font-semibold rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-slate-900"
                  >
                    Dismiss
                  </button>
                  <button
                    type="button"
                    onClick={confirmPendingAction}
                    className="min-h-12 px-5 text-lg font-semibold rounded-xl bg-red-700 hover:bg-red-800 text-white inline-flex items-center gap-2"
                  >
                    <Crosshair className="w-5 h-5" aria-hidden="true" />
                    Show me the Sign button
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={cancelPendingAction}
                  className="min-h-12 px-5 text-lg font-semibold rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-slate-900"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={confirmPendingAction}
                  className="min-h-12 px-5 text-lg font-semibold rounded-xl bg-blue-700 hover:bg-blue-800 text-white inline-flex items-center gap-2"
                >
                  <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
                  Yes, do it
                </button>
              </div>
            )}
          </div>
        )}

        {/* Composer */}
        <div className="p-4 border-t border-slate-200 bg-slate-50">
          <form onSubmit={handleSubmit} className="flex items-center gap-2">
            <label htmlFor="copilot-input" className="sr-only">
              Type your question
            </label>
            <input
              id="copilot-input"
              ref={inputRef}
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={isStreaming}
              placeholder="Type your question here"
              className="flex-1 min-w-0 min-h-12 bg-white border-2 border-slate-300 rounded-xl px-4 py-2 text-lg text-slate-900 placeholder-slate-600 focus:outline-none focus:border-blue-700 disabled:opacity-60"
            />
            {isStreaming ? (
              <button
                type="button"
                onClick={stopStreaming}
                className="min-h-12 px-5 text-lg font-semibold rounded-xl bg-red-700 hover:bg-red-800 text-white inline-flex items-center gap-2 shrink-0"
                title="Stop generating"
              >
                <Square className="w-5 h-5 fill-current" aria-hidden="true" />
                <span>Stop</span>
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim()}
                className="min-h-12 px-5 text-lg font-semibold rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-50 text-white inline-flex items-center gap-2 shrink-0"
                aria-label="Send Copilot Prompt"
              >
                <Send className="w-5 h-5" aria-hidden="true" />
                <span>Send</span>
              </button>
            )}
          </form>
        </div>
      </aside>
    </div>
  );
}
