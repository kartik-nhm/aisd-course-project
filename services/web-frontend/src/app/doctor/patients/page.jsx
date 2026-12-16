'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Header from '@/components/Header';
import { useAuth } from '@/lib/auth-context';
import { Search, Download, Users, AlertTriangle, ArrowLeft } from 'lucide-react';

function fmtDate(value) {
  if (!value) return 'Not recorded';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? 'Not recorded' : d.toLocaleDateString();
}

export default function DoctorPatientsPage() {
  const { user, loading: authLoading, authFetch } = useAuth();
  const allowed = user && ['doctor', 'admin'].includes(String(user.role || '').toLowerCase());

  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [patients, setPatients] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  const [history, setHistory] = useState(null);
  const [historyError, setHistoryError] = useState('');
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);

  const loadPatients = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await authFetch(`/api/doctor/patients?search=${encodeURIComponent(query)}&limit=100`);
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || data?.message || 'Could not load patients');
      setPatients(data.patients || []);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [authFetch, query]);

  useEffect(() => {
    if (allowed) loadPatients();
  }, [allowed, loadPatients]);

  const openPatient = async (p) => {
    setSelected(p);
    setHistory(null);
    setHistoryError('');
    try {
      const res = await authFetch(`/api/doctor/patients/${encodeURIComponent(p.phone)}/history`);
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || data?.message || 'Could not load history');
      setHistory(data);
    } catch (e) {
      setHistoryError(e.message);
    }
  };

  const downloadPdf = async () => {
    if (!selected) return;
    setDownloading(true);
    setHistoryError('');
    try {
      const res = await authFetch(`/api/records/${encodeURIComponent(selected.phone)}/history.pdf`);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error || data?.message || 'Could not download the history');
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `Visit-history-${selected.phone}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setHistoryError(e.message);
    } finally {
      setDownloading(false);
    }
  };

  const shell = (children) => (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <Header />
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 py-8">{children}</main>
    </div>
  );

  if (authLoading) return shell(<p className="text-sm text-slate-400">Loading...</p>);
  if (!allowed) {
    return shell(
      <div className="p-6 rounded-2xl bg-slate-900 border border-slate-800 max-w-lg">
        <h1 className="font-display text-xl font-bold text-white mb-2">Patient roster</h1>
        <p className="text-sm text-slate-400">
          {user
            ? 'This page is for doctors and administrators. Your account cannot view the patient roster.'
            : 'Sign in with a doctor or administrator account to view your patients.'}
        </p>
      </div>
    );
  }

  const detail = (
    <section aria-label="Visit history" className="bg-slate-900 border border-slate-800 rounded-3xl p-5">
      <button
        type="button"
        onClick={() => setSelected(null)}
        data-agent-id="doctor-patients.btn.back"
        data-agent-action="close-history"
        data-agent-risk="read"
        data-agent-label="Back to patient list"
        className="lg:hidden mb-3 inline-flex items-center gap-1 text-xs text-slate-300 hover:text-white"
      >
        <ArrowLeft className="w-3.5 h-3.5" /> Back to list
      </button>
      {selected && (
        <>
          <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
            <div>
              <h2 className="font-display text-lg font-bold text-white">{selected.name || 'Name not recorded'}</h2>
              <p className="text-xs text-slate-400 font-mono">{selected.phone}</p>
              {selected.allergies && <p className="text-xs text-rose-300 mt-1">Allergies: {selected.allergies}</p>}
            </div>
            <button
              type="button"
              onClick={downloadPdf}
              disabled={downloading}
              data-agent-id="doctor-patients.btn.download-history"
              data-agent-action="download-history-pdf"
              data-agent-risk="read"
              data-agent-label="Download full history (PDF)"
              className="px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-xs font-semibold text-white flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5" />
              {downloading ? 'Preparing...' : 'Download full history (PDF)'}
            </button>
          </div>
          {historyError && <p role="alert" className="text-xs text-rose-300 mb-3">{historyError}</p>}
          {!history && !historyError && <p className="text-sm text-slate-400">Loading history...</p>}
          {history && (
            <ol className="space-y-3">
              {history.visits.map((v) => (
                <li key={v.id} className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 text-xs">
                  <div className="flex flex-wrap justify-between gap-2 mb-1">
                    <strong className="text-white">{fmtDate(v.date)}</strong>
                    <span className="text-slate-400">
                      {v.doctorName || 'Doctor not recorded'} · {v.isSigned ? 'Signed' : 'Draft'}
                    </span>
                  </div>
                  <p className="text-slate-200">
                    Diagnosis: {v.diagnosis.length ? v.diagnosis.join('; ') : 'Not recorded'}
                  </p>
                  {v.symptoms.length > 0 && <p className="text-slate-400">Symptoms: {v.symptoms.join('; ')}</p>}
                  {Object.keys(v.vitals).length > 0 && (
                    <p className="text-slate-400">
                      Vitals: {Object.entries(v.vitals).map(([k, val]) => `${k} ${val}`).join(', ')}
                    </p>
                  )}
                  {v.prescription.length > 0 && (
                    <ul className="mt-1 text-slate-300 list-disc pl-4">
                      {v.prescription.map((m, i) => (
                        <li key={i}>
                          {m.medicine}
                          {[m.dosage, m.frequency, m.duration].filter(Boolean).length > 0 &&
                            ` (${[m.dosage, m.frequency, m.duration].filter(Boolean).join(', ')})`}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </section>
  );

  return shell(
    <>
      <div className="mb-6">
        <h1 className="font-display text-2xl font-bold tracking-tight text-white">Patient roster</h1>
        <p className="text-sm text-slate-400 mt-1">Patients you have consulted, newest visit first.</p>
      </div>

      <div className="grid lg:grid-cols-2 gap-6">
        <section aria-label="Patients" className={selected ? 'hidden lg:block' : ''}>
          <label htmlFor="roster-search" className="sr-only">Search patients</label>
          <div className="relative mb-4">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              id="roster-search"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by name, phone or diagnosis"
              data-agent-id="doctor-patients.input.search"
              data-agent-action="search-patients"
              data-agent-risk="read"
              data-agent-label="Search patients"
              className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-slate-900 border border-slate-800 text-sm text-white focus:outline-none focus:border-blue-500"
            />
          </div>

          {error && (
            <p role="alert" className="mb-3 text-xs text-rose-300 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4" /> {error}
            </p>
          )}
          {loading && patients.length === 0 && <p className="text-sm text-slate-400">Loading patients...</p>}
          {!loading && !error && patients.length === 0 && (
            <div className="p-6 rounded-2xl bg-slate-900 border border-slate-800 text-sm text-slate-400 flex gap-3">
              <Users className="w-5 h-5 shrink-0 text-slate-500" />
              <span>
                {query
                  ? 'No patients match your search.'
                  : 'No patients yet. Patients appear here after their first consultation with you.'}
              </span>
            </div>
          )}
          <ul className="space-y-2">
            {patients.map((p) => (
              <li key={p.phone}>
                <button
                  type="button"
                  onClick={() => openPatient(p)}
                  aria-pressed={selected?.phone === p.phone}
                  data-agent-id={`doctor-patients.row.${p.phone}`}
                  data-agent-action="open-patient-history"
                  data-agent-risk="read"
                  data-agent-label={`Open history for ${p.name || p.phone}`}
                  className={`w-full text-left p-3.5 rounded-xl border transition ${
                    selected?.phone === p.phone
                      ? 'bg-slate-800 border-blue-500'
                      : 'bg-slate-900 border-slate-800 hover:bg-slate-800'
                  }`}
                >
                  <div className="flex flex-wrap justify-between gap-x-3">
                    <strong className="text-sm text-white">{p.name || 'Name not recorded'}</strong>
                    <span className="text-xs font-mono text-slate-400">{p.phone}</span>
                  </div>
                  <div className="text-xs text-slate-400 mt-1">
                    {p.visitCount} {p.visitCount === 1 ? 'visit' : 'visits'} · Last visit {fmtDate(p.lastVisit)}
                  </div>
                  <div className="text-xs text-slate-300 mt-0.5">
                    Last diagnosis: {p.lastDiagnosis.length ? p.lastDiagnosis.join('; ') : 'Not recorded'}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </section>

        <div className={selected ? '' : 'hidden lg:block'}>
          {selected ? detail : (
            <div className="p-6 rounded-2xl bg-slate-900 border border-slate-800 text-sm text-slate-400">
              Select a patient to see their visit history.
            </div>
          )}
        </div>
      </div>
    </>
  );
}
