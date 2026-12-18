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
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <Header />
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-8">{children}</main>
    </div>
  );

  if (authLoading) return shell(<p className="text-lg text-slate-700">Loading...</p>);
  if (!allowed) {
    return shell(
      <div className="p-6 rounded-2xl bg-white border border-slate-200 max-w-lg">
        <h1 className="font-display text-2xl font-bold text-slate-900 mb-2">Patient roster</h1>
        <p className="text-lg text-slate-700">
          {user
            ? 'This page is for doctors and administrators. Your account cannot view the patient roster.'
            : 'Sign in with a doctor or administrator account to view your patients.'}
        </p>
      </div>
    );
  }

  const detail = (
    <section aria-label="Visit history" className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
      <button
        type="button"
        onClick={() => setSelected(null)}
        data-agent-id="doctor-patients.btn.back"
        data-agent-action="close-history"
        data-agent-risk="read"
        data-agent-label="Back to patient list"
        className="lg:hidden mb-4 inline-flex items-center gap-2 min-h-12 px-5 rounded-xl border border-slate-300 bg-white text-lg font-semibold text-slate-900 hover:bg-slate-100"
      >
        <ArrowLeft className="w-5 h-5" /> Back to patient list
      </button>
      {selected && (
        <>
          <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
            <div>
              <h2 className="font-display text-2xl font-bold text-slate-900">{selected.name || 'Name not recorded'}</h2>
              <p className="text-lg text-slate-700 font-mono">{selected.phone}</p>
              {selected.allergies && <p className="text-lg font-semibold text-red-800 mt-2 px-3 py-2 rounded-xl bg-red-50 border border-red-300">Allergies: {selected.allergies}</p>}
            </div>
            <button
              type="button"
              onClick={downloadPdf}
              disabled={downloading}
              data-agent-id="doctor-patients.btn.download-history"
              data-agent-action="download-history-pdf"
              data-agent-risk="read"
              data-agent-label="Download full history (PDF)"
              className="min-h-12 px-5 rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-lg font-semibold text-white flex items-center gap-2"
            >
              <Download className="w-5 h-5" />
              {downloading ? 'Preparing...' : 'Download full history (PDF)'}
            </button>
          </div>
          {historyError && <p role="alert" className="text-base text-red-800 font-medium mb-3">{historyError}</p>}
          {!history && !historyError && <p className="text-lg text-slate-700">Loading history...</p>}
          {history && (
            <ol className="space-y-3">
              {history.visits.map((v) => (
                <li key={v.id} className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-base">
                  <div className="flex flex-wrap justify-between gap-2 mb-1">
                    <strong className="text-lg text-slate-900">{fmtDate(v.date)}</strong>
                    <span className="text-slate-700">
                      {v.doctorName || 'Doctor not recorded'} · {v.isSigned ? 'Signed' : 'Draft'}
                    </span>
                  </div>
                  <p className="text-slate-900">
                    Diagnosis: {v.diagnosis.length ? v.diagnosis.join('; ') : 'Not recorded'}
                  </p>
                  {v.symptoms.length > 0 && <p className="text-slate-700">Symptoms: {v.symptoms.join('; ')}</p>}
                  {Object.keys(v.vitals).length > 0 && (
                    <p className="text-slate-700">
                      Vitals: {Object.entries(v.vitals).map(([k, val]) => `${k} ${val}`).join(', ')}
                    </p>
                  )}
                  {v.prescription.length > 0 && (
                    <ul className="mt-1 text-slate-800 list-disc pl-4">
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
        <h1 className="font-display text-3xl font-bold tracking-tight text-slate-900">Patient roster</h1>
        <p className="text-lg text-slate-700 mt-1">Patients you have consulted, newest visit first.</p>
      </div>

      <div className="grid lg:grid-cols-2 gap-6">
        <section aria-label="Patients" className={selected ? 'hidden lg:block' : ''}>
          <label htmlFor="roster-search" className="block text-lg font-semibold text-slate-900 mb-2">Find a patient</label>
          <div className="relative mb-4">
            <Search className="w-5 h-5 text-slate-600 absolute left-4 top-1/2 -translate-y-1/2" />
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
              className="w-full min-h-12 pl-12 pr-4 rounded-xl bg-white border border-slate-300 text-lg text-slate-900 focus:outline-none focus:border-blue-700 focus:ring-2 focus:ring-blue-700/30"
            />
          </div>

          {error && (
            <p role="alert" className="mb-3 text-base font-medium text-red-800 flex items-center gap-2">
              <AlertTriangle className="w-5 h-5" /> {error}
            </p>
          )}
          {loading && patients.length === 0 && <p className="text-lg text-slate-700">Loading patients...</p>}
          {!loading && !error && patients.length === 0 && (
            <div className="p-6 rounded-2xl bg-white border border-slate-200 text-lg text-slate-700 flex gap-3">
              <Users className="w-6 h-6 shrink-0 text-slate-600" />
              <span>
                {query
                  ? 'No patients match your search.'
                  : 'No patients yet. Patients appear here after their first consultation with you.'}
              </span>
            </div>
          )}
          <ul className="space-y-3">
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
                  className={`w-full text-left p-4 min-h-12 rounded-xl border transition ${
                    selected?.phone === p.phone
                      ? 'bg-white border-blue-700 ring-2 ring-blue-700/30'
                      : 'bg-white border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  <div className="flex flex-wrap justify-between gap-x-3">
                    <strong className="text-xl text-slate-900">{p.name || 'Name not recorded'}</strong>
                    <span className="text-base font-mono text-slate-700">{p.phone}</span>
                  </div>
                  <div className="text-base text-slate-700 mt-1">
                    {p.visitCount} {p.visitCount === 1 ? 'visit' : 'visits'} · Last visit {fmtDate(p.lastVisit)}
                  </div>
                  <div className="text-base text-slate-800 mt-0.5">
                    Last diagnosis: {p.lastDiagnosis.length ? p.lastDiagnosis.join('; ') : 'Not recorded'}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </section>

        <div className={selected ? '' : 'hidden lg:block'}>
          {selected ? detail : (
            <div className="p-6 rounded-2xl bg-white border border-slate-200 text-lg text-slate-700">
              Select a patient to see their visit history.
            </div>
          )}
        </div>
      </div>
    </>
  );
}
