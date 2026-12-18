'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import Header from '@/components/Header';
import { useAuth } from '@/lib/auth-context';
import { HeartPulse, Loader2, Phone, ShieldAlert } from 'lucide-react';

const fmt = (d) => new Date(d).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

function CheckIn({ followUpId, checkIn, onAnswered }) {
  const { authFetch } = useAuth();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const send = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await authFetch(`/api/followups/${followUpId}/checkins/${checkIn.index}/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Your reply could not be sent.');
      setText('');
      onAnswered(data);
    } catch (err) {
      setError(`${err.message} Try again.`);
    } finally {
      setBusy(false);
    }
  };

  if (checkIn.status === 'PENDING') {
    return (
      <li className="rounded-lg border border-slate-800 px-4 py-3 text-sm text-slate-400">
        Check-in opens {fmt(checkIn.dueAt)}.
      </li>
    );
  }
  if (checkIn.status === 'ANSWERED') {
    return (
      <li className="rounded-lg border border-slate-800 px-4 py-3 text-sm">
        <p className="text-slate-400">{checkIn.question}</p>
        <p className="mt-2 text-slate-100">You replied: {checkIn.answer}</p>
        <p className="mt-1 text-xs text-slate-500">{fmt(checkIn.answeredAt)}</p>
      </li>
    );
  }
  if (checkIn.status === 'MISSED') {
    return (
      <li className="rounded-lg border border-slate-800 px-4 py-3 text-sm text-slate-400">
        {checkIn.question}
        <span className="block mt-1 text-xs text-slate-500">This check-in closed without a reply.</span>
      </li>
    );
  }
  return (
    <li className="rounded-lg border border-emerald-500/40 bg-emerald-500/5 px-4 py-4">
      <p className="text-slate-100">{checkIn.question}</p>
      <label htmlFor={`reply-${followUpId}-${checkIn.index}`} className="sr-only">Your reply</label>
      <textarea
        id={`reply-${followUpId}-${checkIn.index}`}
        value={text}
        onChange={(e) => setText(e.target.value)}
        maxLength={1000}
        rows={3}
        className="mt-3 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
        placeholder="For example: a bit better, fever is down, still taking the tablets."
      />
      {error && <p role="alert" className="mt-2 text-sm text-red-300">{error}</p>}
      <button
        type="button"
        onClick={send}
        disabled={busy || !text.trim()}
        className="mt-3 inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 disabled:opacity-50"
      >
        {busy && <Loader2 className="h-4 w-4 animate-spin" />} Send reply
      </button>
      <p className="mt-2 text-xs text-slate-500">Your reply goes to your doctor. It is not medical advice.</p>
    </li>
  );
}

export default function PatientFollowUpsPage() {
  const { user, authFetch, loading: authLoading } = useAuth();
  const [items, setItems] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState(null);

  const load = useCallback(async () => {
    setError('');
    try {
      const res = await authFetch('/api/followups/mine');
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || data.message || 'Follow-ups could not be loaded.');
      setItems(data.followUps || []);
    } catch (err) {
      setError(`${err.message} Check your connection and reload.`);
    }
  }, [authFetch]);

  useEffect(() => {
    if (user?.role === 'patient') load();
  }, [user, load]);

  const answered = (data) => {
    setNotice(data.safetyNotice || (data.doctorNotified ? { title: 'Your doctor has been told', message: 'Thanks for letting us know. Your doctor will review your reply.' } : null));
    load();
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <Header />
      <main className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
        <h1 className="flex items-center gap-2 text-2xl font-semibold"><HeartPulse className="h-6 w-6 text-emerald-400" /> Follow-ups</h1>
        <p className="mt-1 text-slate-400">After each signed visit we check in a few times to see how you are doing and tell your doctor if you need help.</p>

        {notice && (
          <div role="alert" className={`mt-6 rounded-lg border px-4 py-4 ${notice.isEmergency ? 'border-red-500/50 bg-red-500/10' : 'border-emerald-500/40 bg-emerald-500/10'}`}>
            <p className="flex items-center gap-2 font-semibold">{notice.isEmergency && <ShieldAlert className="h-5 w-5 text-red-300" />}{notice.title}</p>
            <p className="mt-1 text-sm text-slate-200 whitespace-pre-line">{notice.message}</p>
            {notice.emergencyNumbers && (
              <p className="mt-2 flex items-center gap-2 text-sm"><Phone className="h-4 w-4" /> {Object.entries(notice.emergencyNumbers).map(([k, v]) => `${k}: ${v}`).join('  ')}</p>
            )}
          </div>
        )}

        {authLoading || (user?.role === 'patient' && items === null && !error) ? (
          <p className="mt-8 text-slate-400"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />Loading your follow-ups</p>
        ) : user?.role !== 'patient' ? (
          <p className="mt-8 text-slate-300">Sign in as a patient to see your follow-ups. <Link href="/" className="underline">Back to home</Link></p>
        ) : error ? (
          <p role="alert" className="mt-8 text-red-300">{error}</p>
        ) : items.length === 0 ? (
          <p className="mt-8 text-slate-300">No follow-ups yet. They start once your doctor signs a prescription after a visit.</p>
        ) : (
          <div className="mt-8 space-y-8">
            {items.map((fu) => (
              <section key={fu.id}>
                <h2 className="text-lg font-semibold">{fu.diagnosis[0] || 'Your visit'}</h2>
                {fu.medicines.length > 0 && <p className="text-sm text-slate-400">Medicines: {fu.medicines.join(', ')}</p>}
                <ul className="mt-3 space-y-3">
                  {fu.checkIns.map((c) => <CheckIn key={c.index} followUpId={fu.id} checkIn={c} onAnswered={answered} />)}
                </ul>
              </section>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
