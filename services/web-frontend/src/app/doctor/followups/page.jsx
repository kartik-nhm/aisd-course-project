'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import Header from '@/components/Header';
import { useAuth } from '@/lib/auth-context';
import { HeartPulse, Loader2 } from 'lucide-react';

const fmt = (d) => new Date(d).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const TREND = { better: 'Better', same: 'Same', worse: 'Worse', unclear: 'Not clear' };
const ADHERENCE = { taking: 'Taking medicine', missed: 'Missed doses', stopped: 'Stopped medicine', unknown: 'Medicine not mentioned' };

function Timeline({ item }) {
  return (
    <ul className="mt-3 space-y-2 text-sm">
      {item.checkIns.map((c) => (
        <li key={c.index} className="rounded-lg border border-slate-800 px-3 py-2">
          <span className="text-slate-400">{c.status === 'ANSWERED' ? `Answered ${fmt(c.answeredAt)}` : c.status === 'MISSED' ? 'No reply' : c.status === 'SENT' ? 'Waiting for reply' : `Opens ${fmt(c.dueAt)}`}</span>
          {c.status === 'ANSWERED' && (
            <>
              <p className="mt-1 text-slate-100">&ldquo;{c.answer}&rdquo;</p>
              {c.assessment && (
                <p className="mt-1 text-xs text-slate-400">
                  {TREND[c.assessment.trend] || 'Not clear'} · {ADHERENCE[c.assessment.adherence] || ADHERENCE.unknown}
                  {c.assessment.newSymptoms?.length ? ` · New: ${c.assessment.newSymptoms.join(', ')}` : ''}
                  {c.assessment.source === 'rule-based' ? ' · read by keyword rules, please check the reply' : ''}
                </p>
              )}
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

function Attention({ item, onDone }) {
  const { authFetch } = useAuth();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const urgent = item.escalation.level === 'urgent';

  const acknowledge = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await authFetch(`/api/followups/${item.id}/acknowledge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ note }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not save.');
      onDone();
    } catch (err) {
      setError(`${err.message} Try again.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className={`rounded-xl border px-4 py-4 ${urgent ? 'border-red-500/50 bg-red-500/5' : 'border-amber-500/40 bg-amber-500/5'}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">{item.patientPhone} · {item.diagnosis[0] || 'Visit'}</h3>
        <span className={`text-xs font-semibold ${urgent ? 'text-red-300' : 'text-amber-300'}`}>{urgent ? 'Urgent: call now' : 'Needs review'}</span>
      </div>
      <p className="mt-1 text-sm text-slate-200">{item.escalation.reason}</p>
      <Timeline item={item} />
      <label htmlFor={`note-${item.id}`} className="mt-3 block text-sm text-slate-300">What did you do? (saved with the record)</label>
      <input
        id={`note-${item.id}`}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        maxLength={500}
        className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm"
        placeholder="For example: called the patient, asked them to visit the clinic"
      />
      {error && <p role="alert" className="mt-2 text-sm text-red-300">{error}</p>}
      <button type="button" onClick={acknowledge} disabled={busy} className="mt-3 inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 disabled:opacity-50">
        {busy && <Loader2 className="h-4 w-4 animate-spin" />} Mark as handled
      </button>
    </article>
  );
}

export default function DoctorFollowUpsPage() {
  const { user, authFetch, loading: authLoading } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const isDoctor = user && ['doctor', 'admin'].includes(user.role);

  const load = useCallback(async () => {
    setError('');
    try {
      const res = await authFetch('/api/followups/doctor/inbox');
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || json.message || 'The inbox could not be loaded.');
      setData(json);
    } catch (err) {
      setError(`${err.message} Check your connection and reload.`);
    }
  }, [authFetch]);

  useEffect(() => { if (isDoctor) load(); }, [isDoctor, load]);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <Header />
      <main className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
        <h1 className="flex items-center gap-2 text-2xl font-semibold"><HeartPulse className="h-6 w-6 text-emerald-400" /> Follow-ups</h1>
        <p className="mt-1 text-slate-400">Patients are checked in with after you sign a prescription. They show here when they get worse, stop their medicine, report a danger sign or stop replying.</p>

        {authLoading || (isDoctor && !data && !error) ? (
          <p className="mt-8 text-slate-400"><Loader2 className="mr-2 inline h-4 w-4 animate-spin" />Loading</p>
        ) : !isDoctor ? (
          <p className="mt-8 text-slate-300">Sign in as a doctor to see follow-ups. <Link href="/" className="underline">Back to home</Link></p>
        ) : error ? (
          <p role="alert" className="mt-8 text-red-300">{error}</p>
        ) : (
          <>
            <h2 className="mt-8 text-lg font-semibold">Needs your attention ({data.needsAttention.length})</h2>
            {data.needsAttention.length === 0 ? (
              <p className="mt-2 text-slate-300">Nobody needs a call right now.</p>
            ) : (
              <div className="mt-3 space-y-4">{data.needsAttention.map((i) => <Attention key={i.id} item={i} onDone={load} />)}</div>
            )}
            <h2 className="mt-10 text-lg font-semibold">Other follow-ups ({data.others.length})</h2>
            {data.others.length === 0 ? (
              <p className="mt-2 text-slate-300">None yet. Sign a prescription to start one.</p>
            ) : (
              <div className="mt-3 space-y-4">
                {data.others.map((i) => (
                  <details key={i.id} className="rounded-xl border border-slate-800 px-4 py-3">
                    <summary className="cursor-pointer text-sm">{i.patientPhone} · {i.diagnosis[0] || 'Visit'} · {i.status === 'COMPLETED' ? 'Completed' : 'In progress'}</summary>
                    {i.escalation.acknowledgedAt && <p className="mt-2 text-sm text-slate-400">Handled: {i.escalation.doctorNote || 'no note'}</p>}
                    <Timeline item={i} />
                  </details>
                ))}
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
