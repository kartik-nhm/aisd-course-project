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
      <li className="rounded-2xl border border-slate-200 bg-white px-5 py-4 text-lg text-slate-700">
        Check-in opens {fmt(checkIn.dueAt)}.
      </li>
    );
  }
  if (checkIn.status === 'ANSWERED') {
    return (
      <li className="rounded-2xl border border-slate-200 bg-white px-5 py-4 text-lg">
        <p className="text-slate-700">{checkIn.question}</p>
        <p className="mt-2 text-slate-900">You replied: {checkIn.answer}</p>
        <p className="mt-1 text-base text-slate-700">{fmt(checkIn.answeredAt)}</p>
      </li>
    );
  }
  if (checkIn.status === 'MISSED') {
    return (
      <li className="rounded-2xl border border-slate-200 bg-white px-5 py-4 text-lg text-slate-700">
        {checkIn.question}
        <span className="block mt-1 text-base text-slate-600">This check-in closed without a reply.</span>
      </li>
    );
  }
  return (
    <li className="rounded-2xl border border-emerald-300 bg-emerald-50 px-5 py-5">
      <p className="text-slate-900">{checkIn.question}</p>
      <label htmlFor={`reply-${followUpId}-${checkIn.index}`} className="mt-4 block text-lg font-semibold text-slate-900">Your reply to the doctor</label>
      <textarea
        id={`reply-${followUpId}-${checkIn.index}`}
        value={text}
        onChange={(e) => setText(e.target.value)}
        maxLength={1000}
        rows={3}
        className="mt-2 w-full min-h-12 rounded-xl border border-slate-300 bg-white px-4 py-3 text-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
        placeholder="For example: a bit better, fever is down, still taking the tablets."
      />
      {error && <p role="alert" className="mt-2 text-base text-red-700">{error}</p>}
      <button
        type="button"
        onClick={send}
        disabled={busy || !text.trim()}
        className="mt-4 inline-flex min-h-12 items-center gap-2 rounded-xl bg-blue-700 px-5 text-lg font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
      >
        {busy && <Loader2 className="h-5 w-5 animate-spin" />} Send my reply
      </button>
      <p className="mt-3 text-base text-slate-700">Your reply goes to your doctor. It is not medical advice.</p>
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
    if (String(user?.role || '').toLowerCase() === 'patient') load();
  }, [user, load]);

  const answered = (data) => {
    setNotice(data.safetyNotice || (data.doctorNotified ? { title: 'Your doctor has been told', message: 'Thanks for letting us know. Your doctor will review your reply.' } : null));
    load();
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <Header />
      <main className="mx-auto max-w-3xl px-4 py-8 sm:px-6 leading-relaxed">
        <h1 className="flex items-center gap-3 text-3xl font-bold"><HeartPulse className="h-8 w-8 text-emerald-700" /> How are you feeling?</h1>
        <p className="mt-3 rounded-2xl border border-blue-300 bg-blue-50 px-5 py-4 text-lg text-blue-900"><strong>What to do here:</strong> Answer the question below in your own words, then press &quot;Send my reply&quot;. Your doctor will read it. After each visit we ask a few times how you are doing.</p>

        {notice && (
          <div role="alert" className={`mt-6 rounded-2xl border px-5 py-5 ${notice.isEmergency ? 'border-red-300 bg-red-50 text-red-900' : 'border-emerald-300 bg-emerald-50 text-emerald-900'}`}>
            <p className="flex items-center gap-2 text-xl font-semibold">{notice.isEmergency && <ShieldAlert className="h-6 w-6 text-red-700" />}{notice.title}</p>
            <p className="mt-1 text-lg whitespace-pre-line">{notice.message}</p>
            {notice.emergencyNumbers && (
              <p className="mt-2 flex items-center gap-2 text-lg font-semibold"><Phone className="h-5 w-5" /> {Object.entries(notice.emergencyNumbers).map(([k, v]) => `${k}: ${v}`).join('  ')}</p>
            )}
          </div>
        )}

        {authLoading || (String(user?.role || '').toLowerCase() === 'patient' && items === null && !error) ? (
          <p className="mt-8 text-lg text-slate-700"><Loader2 className="mr-2 inline h-5 w-5 animate-spin" />Loading your follow-ups</p>
        ) : String(user?.role || '').toLowerCase() !== 'patient' ? (
          <p className="mt-8 text-lg text-slate-700">Sign in as a patient to see your follow-ups. <Link href="/" className="font-semibold text-blue-700 underline">Back to home</Link></p>
        ) : error ? (
          <p role="alert" className="mt-8 text-lg text-red-700">{error}</p>
        ) : items.length === 0 ? (
          <p className="mt-8 text-lg text-slate-700">No follow-ups yet. They start once your doctor signs a prescription after a visit.</p>
        ) : (
          <div className="mt-8 space-y-8">
            {items.map((fu) => (
              <section key={fu.id}>
                <h2 className="text-2xl font-bold">{fu.diagnosis[0] || 'Your visit'}</h2>
                {fu.medicines.length > 0 && <p className="text-lg text-slate-700">Medicines: {fu.medicines.join(', ')}</p>}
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
