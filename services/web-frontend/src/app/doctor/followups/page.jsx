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
    <ul className="mt-3 space-y-2 text-base">
      {item.checkIns.map((c) => (
        <li key={c.index} className="rounded-xl border border-slate-200 bg-white px-4 py-3">
          <span className="text-slate-700">{c.status === 'ANSWERED' ? `Answered ${fmt(c.answeredAt)}` : c.status === 'MISSED' ? 'No reply' : c.status === 'SENT' ? 'Waiting for reply' : `Opens ${fmt(c.dueAt)}`}</span>
          {c.status === 'ANSWERED' && (
            <>
              <p className="mt-1 text-slate-900">&ldquo;{c.answer}&rdquo;</p>
              {c.assessment && (
                <p className="mt-1 text-base text-slate-700">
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
    <article className={`rounded-2xl border px-5 py-5 ${urgent ? 'border-red-300 bg-red-50' : 'border-amber-300 bg-amber-50'}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-xl font-semibold text-slate-900">{item.patientPhone} · {item.diagnosis[0] || 'Visit'}</h3>
        <span className={`text-base font-bold ${urgent ? 'text-red-800' : 'text-amber-900'}`}>{urgent ? 'Urgent: call now' : 'Needs review'}</span>
      </div>
      <p className="mt-1 text-lg text-slate-800">{item.escalation.reason}</p>
      <Timeline item={item} />
      <label htmlFor={`note-${item.id}`} className="mt-4 block text-lg font-semibold text-slate-900">What did you do? (saved with the record)</label>
      <input
        id={`note-${item.id}`}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        maxLength={500}
        className="mt-1 w-full min-h-12 rounded-xl border border-slate-300 bg-white px-4 text-lg text-slate-900"
        placeholder="For example: called the patient, asked them to visit the clinic"
      />
      {error && <p role="alert" className="mt-2 text-base font-medium text-red-800">{error}</p>}
      <button type="button" onClick={acknowledge} disabled={busy} className="mt-4 inline-flex min-h-12 items-center gap-2 rounded-xl bg-blue-700 hover:bg-blue-800 px-5 text-lg font-semibold text-white disabled:opacity-50">
        {busy && <Loader2 className="h-5 w-5 animate-spin" />} Mark as handled
      </button>
    </article>
  );
}

export default function DoctorFollowUpsPage() {
  const { user, authFetch, loading: authLoading } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const isDoctor = user && ['doctor', 'admin'].includes(String(user.role || '').toLowerCase());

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
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <Header />
      <main className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
        <h1 className="flex items-center gap-2 text-3xl font-bold text-slate-900"><HeartPulse className="h-8 w-8 text-blue-700" /> Follow-ups</h1>
        <p className="mt-2 text-lg text-slate-700">Patients are checked in with after you sign a prescription. They show here when they get worse, stop their medicine, report a danger sign or stop replying.</p>

        {authLoading || (isDoctor && !data && !error) ? (
          <p className="mt-8 text-lg text-slate-700"><Loader2 className="mr-2 inline h-5 w-5 animate-spin" />Loading</p>
        ) : !isDoctor ? (
          <p className="mt-8 text-lg text-slate-800">Sign in as a doctor to see follow-ups. <Link href="/" className="underline font-semibold text-blue-700">Back to home</Link></p>
        ) : error ? (
          <p role="alert" className="mt-8 text-lg font-medium text-red-800">{error}</p>
        ) : (
          <>
            <h2 className="mt-8 text-2xl font-bold text-slate-900">Needs your attention ({data.needsAttention.length})</h2>
            {data.needsAttention.length === 0 ? (
              <p className="mt-2 text-lg text-slate-800">Nobody needs a call right now.</p>
            ) : (
              <div className="mt-3 space-y-4">{data.needsAttention.map((i) => <Attention key={i.id} item={i} onDone={load} />)}</div>
            )}
            <h2 className="mt-10 text-2xl font-bold text-slate-900">Other follow-ups ({data.others.length})</h2>
            {data.others.length === 0 ? (
              <p className="mt-2 text-lg text-slate-800">None yet. Sign a prescription to start one.</p>
            ) : (
              <div className="mt-3 space-y-4">
                {data.others.map((i) => (
                  <details key={i.id} className="rounded-2xl border border-slate-200 bg-white px-5 py-3">
                    <summary className="cursor-pointer min-h-12 flex items-center text-lg font-semibold text-slate-900">{i.patientPhone} · {i.diagnosis[0] || 'Visit'} · {i.status === 'COMPLETED' ? 'Completed' : 'In progress'}</summary>
                    {i.escalation.acknowledgedAt && <p className="mt-2 text-base text-slate-700">Handled: {i.escalation.doctorNote || 'no note'}</p>}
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
