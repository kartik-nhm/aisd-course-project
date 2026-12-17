'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import Header from '@/components/Header';
import { BACKEND_BASE_URL } from '@/lib/runtime-config';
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
  FileText,
  Download,
  AlertTriangle,
  User,
  Calendar,
  Stethoscope,
  Clock,
  ShieldCheck,
  Search,
  RefreshCw,
  Upload,
  Trash2,
  Eye,
  X,
  ShieldAlert,
} from 'lucide-react';

function hasKnownAllergies(allergies) {
  const val = String(allergies || '').trim();
  if (!val) return false;
  return !/^(none|none recorded|no known allergies|n\/a|nil|-)$/i.test(val);
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read selected file'));
    reader.readAsDataURL(file);
  });
}

export default function PatientRecordsPage() {
  const { user, demoLogin, authFetch } = useAuth();
  const { registerTool } = useCopilot();

  const [phoneInput, setPhoneInput] = useState('');
  const [activePhone, setActivePhone] = useState('');
  const [patient, setPatient] = useState(null);
  const [history, setHistory] = useState([]);
  const [documents, setDocuments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [docsLoading, setDocsLoading] = useState(false);
  const [error, setError] = useState('');

  // Document upload state
  const [docTitle, setDocTitle] = useState('');
  const [docType, setDocType] = useState('Lab Report');
  const [docFile, setDocFile] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [docError, setDocError] = useState('');
  const [previewDoc, setPreviewDoc] = useState(null);
  const [dateFilter, setDateFilter] = useState('ALL'); // 'ALL' | '7D' | '30D'

  // Sync phone with signed-in patient if applicable
  useEffect(() => {
    if (user?.phone && String(user.role || '').toLowerCase().includes('patient')) {
      const cleaned = String(user.phone).trim();
      setPhoneInput(cleaned);
      setActivePhone(cleaned);
    }
  }, [user?.phone, user?.role]);

  const fetchRecords = useCallback(async (targetPhone) => {
    const cleanPhone = String(targetPhone || '').trim();
    if (!cleanPhone) return;
    setLoading(true);
    setError('');
    try {
      const res = await authFetch(
        `${BACKEND_BASE_URL}/api/consultation/records/${encodeURIComponent(cleanPhone)}`
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || 'Unable to load patient records');
      }
      setPatient(data.patient || null);
      setHistory(Array.isArray(data.history) ? data.history : []);
    } catch (err) {
      setError(err.message || 'Failed to fetch patient health records');
      setPatient(null);
      setHistory([]);
    } finally {
      setLoading(false);
    }
  }, [authFetch]);

  const fetchDocuments = useCallback(async (targetPhone) => {
    const cleanPhone = String(targetPhone || '').trim();
    if (!cleanPhone) return;
    setDocsLoading(true);
    try {
      const res = await authFetch(
        `${BACKEND_BASE_URL}/api/consultation/records/${encodeURIComponent(cleanPhone)}/documents`
      );
      if (res.ok) {
        const data = await res.json();
        const list = Array.isArray(data) ? data : data.documents || [];
        setDocuments(list);
      } else {
        setDocuments([]);
      }
    } catch {
      setDocuments([]);
    } finally {
      setDocsLoading(false);
    }
  }, [authFetch]);

  useEffect(() => {
    if (!activePhone) {
      setLoading(false);
      return;
    }
    fetchRecords(activePhone);
    fetchDocuments(activePhone);
  }, [activePhone, fetchRecords, fetchDocuments]);

  useEffect(() => {
    return registerTool({
      name: 'ui_load_patient_records',
      description: 'Lookup and load patient EHR history and lab documents by phone number.',
      risk: 'read',
      targetAgentId: 'records.input.phone',
      parametersSchema: {
        type: 'object',
        properties: {
          phone: { type: 'string' },
        },
        required: ['phone'],
      },
      handler: async ({ phone } = {}) => {
        const clean = String(phone || '').trim();
        if (!clean) return { loaded: false, error: 'Phone number required' };
        setPhoneInput(clean);
        if (clean === activePhone) {
          await Promise.all([fetchRecords(clean), fetchDocuments(clean)]);
        } else {
          setActivePhone(clean);
        }
        return { loaded: true, phone: clean };
      },
    });
  }, [registerTool, activePhone, fetchRecords, fetchDocuments]);

  const handleLookupSubmit = (e) => {
    e.preventDefault();
    if (phoneInput.trim()) {
      setActivePhone(phoneInput.trim());
    }
  };

  // The PDF endpoint needs the login token, so fetch with authFetch and open a blob URL.
  const downloadPdf = async (consultationId) => {
    setError('');
    try {
      const res = await authFetch(
        `${BACKEND_BASE_URL}/api/consultation/prescription/pdf/${encodeURIComponent(consultationId)}`
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error || data?.message || 'Could not download the prescription');
      }
      const url = URL.createObjectURL(await res.blob());
      const win = window.open(url, '_blank');
      if (!win) {
        const a = document.createElement('a');
        a.href = url;
        a.download = `Prescription-${consultationId}.pdf`;
        a.click();
      }
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      setError(err.message);
    }
  };

  const [historyDownloading, setHistoryDownloading] = useState(false);
  const downloadFullHistory = async () => {
    const phone = patient?.phone || activePhone;
    if (!phone) return;
    setHistoryDownloading(true);
    setError('');
    try {
      const res = await authFetch(`/api/records/${encodeURIComponent(phone)}/history.pdf`);
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error || data?.message || 'Could not download the visit history');
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `Visit-history-${phone}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.message);
    } finally {
      setHistoryDownloading(false);
    }
  };

  const handleUploadDocument = async (e) => {
    e.preventDefault();
    setDocError('');
    if (!docTitle.trim() && !docFile) {
      setDocError('Please enter a document title or select a file.');
      return;
    }

    setUploading(true);
    try {
      const resolvedName = docTitle.trim() || docFile?.name || 'Medical Document';
      const resolvedType = docFile?.type || docType;
      const endpoint = `${BACKEND_BASE_URL}/api/consultation/records/${encodeURIComponent(
        activePhone
      )}/documents`;

      let res;
      if (docFile) {
        const formData = new FormData();
        formData.append('file', docFile);
        formData.append('fileName', resolvedName);
        formData.append('title', resolvedName);
        formData.append('fileType', resolvedType);

        res = await authFetch(endpoint, {
          method: 'POST',
          body: formData,
        });

        // Fallback to JSON dataUrl payload if backend route expects JSON body
        if (res.status === 400 || res.status === 415) {
          const dataUrl = await readFileAsDataUrl(docFile);
          res = await authFetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              fileName: resolvedName,
              fileType: resolvedType,
              fileUrl: dataUrl,
            }),
          });
        }
      } else {
        res = await authFetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fileName: resolvedName,
            fileType: docType,
            fileUrl: `data:text/plain;charset=utf-8,${encodeURIComponent(`${docType}: ${resolvedName}`)}`,
          }),
        });
      }

      if (res.status === 401 || res.status === 403) {
        setDocError('Authentication required to upload documents. Use 1-click Demo Patient sign-in below.');
        return;
      }

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || data?.message || 'Document upload failed');
      }

      setDocTitle('');
      setDocFile(null);
      await fetchDocuments(activePhone);
    } catch (err) {
      setDocError(err.message || 'Unable to upload document');
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteDocument = async (doc) => {
    const docId = doc.uuid || doc._id;
    if (!docId) return;
    setDocError('');
    try {
      const res = await authFetch(
        `${BACKEND_BASE_URL}/api/consultation/records/${encodeURIComponent(
          activePhone
        )}/documents/${encodeURIComponent(docId)}`,
        { method: 'DELETE' }
      );
      if (res.status === 401 || res.status === 403) {
        setDocError('Sign in as Demo Patient (Kartik) to remove documents.');
        return;
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error || data?.message || 'Failed to delete document');
      }
      await fetchDocuments(activePhone);
    } catch (err) {
      setDocError(err.message || 'Unable to delete document');
    }
  };

  const latestVitals = history[0]?.summary_data?.vitals || {};
  const allergyAlert = hasKnownAllergies(patient?.allergies);
  const filteredHistory = history.filter((record) => {
    if (dateFilter === 'ALL') return true;
    const days = dateFilter === '7D' ? 7 : 30;
    const dt = record?.datetime ? new Date(record.datetime).getTime() : 0;
    if (!dt || Number.isNaN(dt)) return true;
    return Date.now() - dt <= days * 24 * 60 * 60 * 1000;
  });

  useVacpEntity({
    id: 'records.portal',
    kind: 'portal',
    title: 'Patient Electronic Health Records',
    description: 'Longitudinal consultation summaries, vital history, lab documents, and signed PDF prescriptions.',
    edges: [
      { to: 'records.filter.phone', relation: 'contains' },
      { to: 'records.table.history', relation: 'contains' },
      { to: 'records.panel.documents', relation: 'contains' },
    ],
  });

  useVacpEntity({
    id: 'records.filter.phone',
    kind: 'control',
    title: 'Patient Phone Lookup',
    description: 'Search longitudinal EHR records and documents by patient phone.',
    domAgentId: 'records.input.phone',
    edges: [
      { to: 'records.table.history', relation: 'filters' },
      { to: 'records.panel.documents', relation: 'filters' },
    ],
  });

  useVacpEntity({
    id: 'records.table.history',
    kind: 'table',
    title: 'Consultation & Prescription History',
    description: 'Chronological consultation notes, diagnoses, and prescribed regimens.',
    dataHandleId: 'patient_records_ds',
  });

  useVacpEntity({
    id: 'records.panel.documents',
    kind: 'view',
    title: 'Medical Documents & Lab Reports',
    description: 'Uploaded lab reports, scans, and discharge summaries.',
    domAgentId: 'records.doc.upload',
  });

  useVacpState('dateFilter', dateFilter, {
    bucket: 'params',
    onRollback: (prevVal) => setDateFilter(String(prevVal || 'ALL')),
  });
  useVacpState('recordsLoadedCount', filteredHistory.length, { bucket: 'summaryMetrics' });
  useVacpState('documentsCount', documents.length, { bucket: 'summaryMetrics' });
  useVacpState('hasAllergyAlert', allergyAlert, { bucket: 'summaryMetrics' });

  const patientRecordsSchema = {
    dataHandleId: 'patient_records_ds',
    description: 'Scoped longitudinal consultation records (diagnosis, triageSeverity, datetime, doctorName, prescriptionCount).',
    piiPolicy: 'rbac_scoped_clinical_summary',
    fields: [
      { name: 'consultationId', type: 'string' },
      { name: 'doctorName', type: 'string' },
      { name: 'triageSeverity', type: 'string' },
      { name: 'diagnosis', type: 'string' },
      { name: 'prescriptionCount', type: 'number' },
      { name: 'datetime', type: 'string' },
    ],
  };

  useVacpDataHandle('patient_records_ds', {
    schema: patientRecordsSchema,
    queryFn: (query) =>
      inspectBackendOrLocalData({
        backendBaseUrl: BACKEND_BASE_URL,
        authFetch,
        query,
        localRows: filteredHistory.map((rec, idx) => ({
          consultationId: String(rec._id || `rec-${idx}`),
          doctorName: rec.doctorName || 'Doctor not recorded',
          triageSeverity: rec.triage?.severity || 'Low',
          diagnosis: (rec.summary_data?.diagnosis || []).join(', '),
          prescriptionCount: (rec.summary_data?.prescription || []).length,
          datetime: rec.datetime || null,
        })),
        schema: patientRecordsSchema,
      }),
  });

  useVacpAction({
    id: 'records.load_by_phone',
    targetRef: 'records.filter.phone',
    title: 'Load Records by Phone',
    description: 'Load patient EHR history and lab documents for a given phone number.',
    risk: 'read',
    domAgentId: 'records.input.phone',
    parametersSchema: {
      type: 'object',
      properties: { phone: { type: 'string' } },
      required: ['phone'],
    },
    handler: async ({ phone }) => {
      const clean = String(phone || '').trim();
      setPhoneInput(clean);
      if (clean === activePhone) {
        await Promise.all([fetchRecords(clean), fetchDocuments(clean)]);
      } else {
        setActivePhone(clean);
      }
      return { loaded: true };
    },
  });

  useVacpAction({
    id: 'records.filter_by_date',
    targetRef: 'records.table.history',
    title: 'Filter Records by Date Window',
    description: 'Filter consultation history timeline to ALL, last 7 days (7D), or last 30 days (30D).',
    risk: 'read',
    parametersSchema: {
      type: 'object',
      properties: {
        window: { type: 'string', enum: ['ALL', '7D', '30D'] },
      },
      required: ['window'],
    },
    handler: async ({ window: win = 'ALL' }) => {
      setDateFilter(win);
      return { dateFilter: win };
    },
  });

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <Header />

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 py-8">
        {/* Page Header & Phone Lookup */}
        <div className="flex flex-col lg:flex-row lg:items-end justify-between pb-6 border-b border-slate-800 gap-4 mb-8">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-white">
              Patient Electronic Health Records
            </h1>
            <p className="text-sm text-slate-400 mt-1 max-w-2xl leading-relaxed">
              Longitudinal consultation summaries, clinical vital history, uploaded lab reports, and signed PDF prescriptions.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <form onSubmit={handleLookupSubmit} className="flex items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="tel"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  data-agent-id="records.input.phone"
                  data-agent-action="input-phone"
                  data-agent-risk="read"
                  data-agent-label="Patient Phone Lookup Input"
                  placeholder="Patient phone"
                  className="pl-8 pr-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs text-white font-mono w-36 focus:outline-none focus:border-blue-500"
                />
              </div>
              <button
                type="submit"
                data-agent-id="records.btn.lookup"
                data-agent-action="lookup-records"
                data-agent-risk="read"
                data-agent-label="Lookup Patient Records"
                className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-white transition"
              >
                Lookup
              </button>
              <button
                type="button"
                onClick={() => {
                  fetchRecords(activePhone);
                  fetchDocuments(activePhone);
                }}
                data-agent-id="records.btn.refresh"
                data-agent-action="refresh-records"
                data-agent-risk="read"
                data-agent-label="Refresh Records"
                className="p-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-white transition"
                title="Refresh Records"
              >
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </form>

            <button
              type="button"
              onClick={downloadFullHistory}
              disabled={historyDownloading || !activePhone}
              data-agent-id="records.btn.download-history"
              data-agent-action="download-history-pdf"
              data-agent-risk="read"
              data-agent-label="Download full history (PDF)"
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-60 text-xs font-semibold text-white flex items-center gap-1.5 transition"
            >
              <Download className="w-3.5 h-3.5" />
              {historyDownloading ? 'Preparing...' : 'Download full history (PDF)'}
            </button>

            <Link
              href="/patient/consultation"
              className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white shadow-sm flex items-center gap-1.5 transition"
            >
              <Stethoscope className="w-3.5 h-3.5" />
              New Telehealth Consultation
            </Link>
          </div>
        </div>

        {error && (
          <div className="mb-6 p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Patient Profile & Safety Card */}
        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-6 mb-8">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6 pb-6 border-b border-slate-800">
            <div className="flex items-center gap-4">
              <div className="w-14 h-14 rounded-2xl bg-blue-600/20 border border-blue-500/30 flex items-center justify-center text-blue-400 shadow-lg shadow-blue-500/10">
                <User className="w-7 h-7" />
              </div>
              <div>
                <h2 className="text-lg font-bold text-white flex flex-wrap items-center gap-2">
                  {patient?.name || (loading ? 'Loading patient...' : 'Patient Record')}
                  <span className="text-xs font-mono font-normal px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                    Ph: {patient?.phone || activePhone}
                  </span>
                </h2>
                <div className="text-xs text-slate-400 mt-1 flex flex-wrap gap-x-4 gap-y-1">
                  <span>Age: <strong>{patient?.age || '—'}</strong></span>
                  <span>Gender: <strong>{patient?.gender || '—'}</strong></span>
                  <span>Blood Type: <strong>{patient?.bloodType || '—'}</strong></span>
                  <span>Region Pincode: <strong>{patient?.pincode || '—'}</strong></span>
                </div>
              </div>
            </div>

            {/* Dynamic Allergy Banner */}
            {allergyAlert ? (
              <div className="p-3.5 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-3 max-w-md">
                <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0" />
                <div>
                  <strong className="block text-rose-200">Patient Recorded Drug Allergies:</strong>
                  <span>{patient.allergies}</span>
                </div>
              </div>
            ) : (
              <div className="p-3.5 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-3 max-w-md">
                <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0" />
                <div>
                  <strong className="block text-emerald-200">Drug Allergy Status:</strong>
                  <span>{patient ? 'No drug allergies on record' : 'Look up a patient to see allergies'}</span>
                </div>
              </div>
            )}
          </div>

          {/* Dynamic Vitals Baseline Bar */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mt-6">
            <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800">
              <span className="text-[10px] text-slate-400 uppercase tracking-wider block">Latest BP</span>
              <span className="font-mono text-sm font-bold text-emerald-400">
                {latestVitals.bloodPressure || latestVitals.bp || '—'}
              </span>
            </div>
            <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800">
              <span className="text-[10px] text-slate-400 uppercase tracking-wider block">Pulse</span>
              <span className="font-mono text-sm font-bold text-emerald-400">
                {latestVitals.pulse || '—'}
              </span>
            </div>
            <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800">
              <span className="text-[10px] text-slate-400 uppercase tracking-wider block">SpO2 Oxygen</span>
              <span className="font-mono text-sm font-bold text-emerald-400">
                {latestVitals.spo2 || '—'}
              </span>
            </div>
            <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800">
              <span className="text-[10px] text-slate-400 uppercase tracking-wider block">Temperature</span>
              <span className="font-mono text-sm font-bold text-emerald-400">
                {latestVitals.temperature || latestVitals.temp || '—'}
              </span>
            </div>
          </div>
        </div>

        {/* Medical Documents & Lab Reports Section */}
        <section className="bg-slate-900 border border-slate-800 rounded-3xl p-6 mb-8">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-800 mb-5">
            <div>
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <FileText className="w-4 h-4 text-blue-400" />
                Medical Documents & Lab Reports ({documents.length})
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Upload diagnostic lab reports, scans, or prior discharge summaries for physician review.
              </p>
            </div>

            {!user && (
              <button
                type="button"
                onClick={() => demoLogin('patient')}
                className="px-3.5 py-2 rounded-xl bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/30 text-blue-300 text-xs font-semibold inline-flex items-center gap-1.5 transition"
              >
                <ShieldAlert className="w-3.5 h-3.5" />
                Sign in as Demo Patient (Kartik)
              </button>
            )}
          </div>

          {docError && (
            <div className="mb-4 p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center justify-between gap-3">
              <span>{docError}</span>
              {!user && (
                <button
                  type="button"
                  onClick={() => demoLogin('patient')}
                  className="px-2.5 py-1 rounded-lg bg-rose-500 text-white text-[11px] font-semibold shrink-0"
                >
                  Demo Patient Sign-In
                </button>
              )}
            </div>
          )}

          <form onSubmit={handleUploadDocument} className="grid grid-cols-1 sm:grid-cols-4 gap-3 mb-5">
            <input
              type="text"
              value={docTitle}
              onChange={(e) => setDocTitle(e.target.value)}
              data-agent-id="records.doc.title-input"
              data-agent-action="input-doc-title"
              data-agent-risk="read"
              data-agent-label="Medical Report Title"
              placeholder="Report title (e.g. CBC Blood Panel)"
              className="px-3.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
            />
            <select
              value={docType}
              onChange={(e) => setDocType(e.target.value)}
              data-agent-id="records.doc.type-select"
              data-agent-action="select-doc-type"
              data-agent-risk="read"
              data-agent-label="Medical Document Type"
              className="px-3.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-blue-500"
            >
              <option value="Lab Report">Lab Report</option>
              <option value="Imaging / X-Ray">Imaging / X-Ray</option>
              <option value="Discharge Summary">Discharge Summary</option>
              <option value="Prescription Scan">Prescription Scan</option>
              <option value="Other">Other</option>
            </select>
            <input
              type="file"
              accept=".pdf,image/*,.txt"
              onChange={(e) => setDocFile(e.target.files?.[0] || null)}
              data-agent-id="records.doc.file-input"
              data-agent-action="select-doc-file"
              data-agent-risk="read"
              data-agent-label="Select Medical Report File"
              className="px-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-300 file:mr-2 file:py-1 file:px-2.5 file:rounded-lg file:border-0 file:bg-slate-800 file:text-slate-200 file:text-xs"
            />
            <button
              type="submit"
              disabled={uploading}
              data-agent-id="records.doc.upload"
              data-agent-action="upload-document"
              data-agent-risk="write"
              data-agent-label="Upload Medical Report"
              className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition disabled:opacity-50"
            >
              <Upload className="w-3.5 h-3.5" />
              {uploading ? 'Uploading...' : 'Upload Report'}
            </button>
          </form>

          {docsLoading ? (
            <div className="text-xs text-slate-400 py-4 text-center">Loading documents...</div>
          ) : documents.length === 0 ? (
            <div className="p-6 rounded-2xl bg-slate-950 border border-slate-800 text-center text-xs text-slate-500">
              No lab reports or medical documents uploaded yet for phone {activePhone}.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {documents.map((doc, docIdx) => {
                const docKey = doc.uuid || doc._id || `doc-${docIdx}`;
                const docSlug = toAgentSlug(doc.uuid || doc._id || `doc-${docIdx}`);
                return (
                  <div
                    key={docKey}
                    className="p-3.5 rounded-2xl bg-slate-950 border border-slate-800 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-white truncate">{doc.fileName}</div>
                      <div className="text-[11px] text-slate-400 mt-0.5 flex items-center gap-2">
                        <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-[10px]">
                          {doc.fileType}
                        </span>
                        {doc.uploadedAt && (
                          <span>{new Date(doc.uploadedAt).toLocaleDateString()}</span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setPreviewDoc(doc)}
                        data-agent-id="records.doc.preview"
                        data-agent-entity-id={docSlug}
                        data-agent-action="preview-document"
                        data-agent-risk="read"
                        data-agent-label={`Preview Document ${docIdx + 1}`}
                        className="p-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-white transition"
                        title="Preview / Download"
                      >
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteDocument(doc)}
                        data-agent-id="records.doc.delete"
                        data-agent-entity-id={docSlug}
                        data-agent-action="delete-document"
                        data-agent-risk="write"
                        data-agent-label={`Delete Document ${docIdx + 1}`}
                        className="p-2 rounded-lg bg-slate-900 hover:bg-rose-600/20 text-slate-300 hover:text-rose-400 transition"
                        title="Delete Document"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Consultation Records Timeline */}
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <Clock className="w-4 h-4 text-purple-400" />
              Consultation & Prescription History ({filteredHistory.length} records)
            </h3>
            <div className="flex items-center gap-1.5">
              {['ALL', '7D', '30D'].map((win) => (
                <button
                  key={win}
                  type="button"
                  onClick={() => setDateFilter(win)}
                  data-agent-id="records.btn.date-filter"
                  data-agent-entity-id={win.toLowerCase()}
                  data-agent-action="filter-by-date"
                  data-agent-risk="read"
                  data-agent-label={`Filter records ${win}`}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-mono border transition ${
                    dateFilter === win
                      ? 'bg-blue-600 border-blue-500 text-white'
                      : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                  }`}
                >
                  {win}
                </button>
              ))}
            </div>
          </div>

          {loading ? (
            <div className="p-12 text-center bg-slate-900 border border-slate-800 rounded-3xl text-xs text-slate-400">
              Loading longitudinal consultation records...
            </div>
          ) : filteredHistory.length === 0 ? (
            <div className="p-12 text-center bg-slate-900 border border-slate-800 rounded-3xl">
              <FileText className="w-10 h-10 text-slate-600 mx-auto mb-3" />
              <h4 className="text-sm font-semibold text-slate-300">
                No consultation records found for {activePhone}
              </h4>
              <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                Start a teleconsultation to create your first record.
              </p>
              <Link
                href="/patient/consultation"
                className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition"
              >
                <Stethoscope className="w-3.5 h-3.5" />
                Start Consultation
              </Link>
            </div>
          ) : (
            filteredHistory.map((record, index) => (
              <div
                key={record._id || index}
                className="bg-slate-900 border border-slate-800 rounded-3xl p-6 shadow-xl space-y-6"
              >
                {/* Record Top Bar */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-4 border-b border-slate-800 gap-4">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-purple-500/10 border border-purple-500/20 flex items-center justify-center text-purple-400">
                      <Stethoscope className="w-5 h-5" />
                    </div>
                    <div>
                      <h4 className="text-sm font-bold text-white">
                        {record.doctorName || 'Doctor not recorded'}
                      </h4>
                      <div className="text-xs text-slate-400 flex flex-wrap items-center gap-2 mt-0.5">
                        <Calendar className="w-3 h-3 text-slate-500" />
                        <span>
                          {new Date(record.datetime).toLocaleDateString()} at{' '}
                          {new Date(record.datetime).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                        <span>·</span>
                        <span className="text-blue-400 font-mono text-[11px]">
                          {record.meetingUuid}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <span className="text-xs font-bold px-2.5 py-1 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 font-mono">
                      Triage: {record.triage?.severity || 'Low'}
                    </span>

                    {record.isSigned ? (
                      <button
                        type="button"
                        onClick={() => downloadPdf(record._id)}
                        data-agent-id="records.btn.download-pdf"
                        data-agent-entity-id={toAgentSlug(record._id || `rec-${index}`)}
                        data-agent-action="download-pdf"
                        data-agent-risk="read"
                        data-agent-label={`Download Prescription PDF ${index + 1}`}
                        className="px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-semibold text-xs shadow-lg shadow-purple-600/20 flex items-center gap-2 transition"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download Prescription (PDF)
                      </button>
                    ) : (
                      <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-amber-500/10 text-amber-300 border border-amber-500/30">
                        Awaiting doctor signature
                      </span>
                    )}
                  </div>
                </div>

                {/* Diagnosis & Symptoms Card */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="p-4 rounded-xl bg-slate-950 border border-slate-800">
                    <span className="text-xs text-slate-400 uppercase tracking-wider block font-medium mb-1">
                      Clinical Diagnosis
                    </span>
                    <div className="text-sm font-semibold text-white">
                      {record.summary_data?.diagnosis?.join(', ') || 'Clinical assessment recorded'}
                    </div>
                  </div>

                  <div className="p-4 rounded-xl bg-slate-950 border border-slate-800">
                    <span className="text-xs text-slate-400 uppercase tracking-wider block font-medium mb-1">
                      Reported Symptoms
                    </span>
                    <div className="flex flex-wrap gap-1.5 mt-1">
                      {record.summary_data?.symptoms?.map((s, i) => (
                        <span
                          key={i}
                          className="text-xs px-2.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-300"
                        >
                          {s}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Prescribed Medications Table */}
                <div>
                  <h5 className="text-xs font-semibold text-slate-300 uppercase tracking-wider mb-2">
                    Official Prescribed Medications
                  </h5>
                  <div className="border border-slate-800 rounded-2xl overflow-hidden bg-slate-950">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-900/80 border-b border-slate-800 text-slate-400 font-mono">
                          <tr>
                            <th className="p-3">Medicine Name</th>
                            <th className="p-3">Dosage</th>
                            <th className="p-3">Standard Frequency</th>
                            <th className="p-3">Duration</th>
                            <th className="p-3">Patient Instructions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800 text-slate-200">
                          {record.summary_data?.prescription?.map((rx, i) => (
                            <tr key={i} className="hover:bg-slate-900/40">
                              <td className="p-3 font-semibold text-white">
                                {rx.drug || rx.medicine}
                              </td>
                              <td className="p-3">{rx.dosage}</td>
                              <td className="p-3 font-mono text-purple-400">{rx.frequency}</td>
                              <td className="p-3">{rx.duration}</td>
                              <td className="p-3 text-slate-400">{rx.instructions}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>

                {/* Doctor Guidance & Follow-up */}
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 flex flex-col sm:flex-row justify-between gap-4 text-xs">
                  <div>
                    <strong className="text-slate-300 block mb-1">Lifestyle & Home Care:</strong>
                    <span className="text-slate-400">
                      {record.summary_data?.lifestyle_advice?.join(' · ') || '—'}
                    </span>
                  </div>
                  <div className="sm:text-right shrink-0">
                    <strong className="text-slate-300 block mb-1">Recommended Follow-up:</strong>
                    <span className="text-purple-400">
                      {record.summary_data?.follow_up_plan?.[0] || 'In 3 days if symptoms persist'}
                    </span>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      </main>

      {/* Document Preview / Download Modal */}
      {previewDoc && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="max-w-2xl w-full bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <div>
                <h3 className="text-base font-bold text-white">{previewDoc.fileName}</h3>
                <p className="text-xs text-slate-400">{previewDoc.fileType}</p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewDoc(null)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="rounded-xl bg-slate-950 border border-slate-800 p-4 max-h-96 overflow-auto flex items-center justify-center">
              {String(previewDoc.fileUrl || '').startsWith('data:image/') ? (
                <img
                  src={previewDoc.fileUrl}
                  alt={previewDoc.fileName}
                  className="max-h-80 rounded-lg object-contain"
                />
              ) : String(previewDoc.fileUrl || '').includes('application/pdf') ? (
                <iframe
                  src={previewDoc.fileUrl}
                  title={previewDoc.fileName}
                  className="w-full h-80 rounded-lg"
                />
              ) : (
                <div className="text-center py-8 text-xs text-slate-400 space-y-2">
                  <FileText className="w-10 h-10 text-blue-400 mx-auto" />
                  <p>Document ready for download.</p>
                </div>
              )}
            </div>

            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPreviewDoc(null)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold"
              >
                Close
              </button>
              {previewDoc.fileUrl && (
                <a
                  href={previewDoc.fileUrl}
                  download={previewDoc.fileName || 'medical-document'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download
                </a>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
