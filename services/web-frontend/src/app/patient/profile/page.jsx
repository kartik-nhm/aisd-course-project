'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import Link from 'next/link';
import Header from '@/components/Header';
import { BACKEND_BASE_URL } from '@/lib/runtime-config';
import { useAuth } from '@/lib/auth-context';
import {
  useVacpEntity,
  useVacpState,
  useVacpAction,
} from '@/lib/vacp/VacpProvider';
import {
  User,
  ShieldAlert,
  ShieldCheck,
  AlertTriangle,
  Plus,
  X,
  Save,
  CheckCircle2,
  Loader2,
  Search,
  ArrowRight,
  FileText,
  Video,
} from 'lucide-react';

const COMMON_ALLERGENS = [
  'Penicillin',
  'Cephalosporins',
  'Sulfa Antibiotics',
  'Aspirin / NSAIDs',
  'Ibuprofen',
  'Codeine',
  'Latex',
  'Contrast Dye',
];

const BLOOD_TYPES = ['O+', 'O-', 'A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'N/A'];
const GENDERS = ['Male', 'Female', 'Other', 'Prefer not to say'];

function parseAllergyList(allergiesStr) {
  const raw = String(allergiesStr || '').trim();
  if (!raw || /^(none|none recorded|no known allergies|nkda|n\/a|nil|-)$/i.test(raw)) {
    return [];
  }
  return Array.from(
    new Set(
      raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    )
  );
}

export default function PatientProfilePage() {
  const { user, demoLogin, authFetch } = useAuth();
  const normalizedRole = String(user?.role || '').toLowerCase();
  const isPatient = normalizedRole === 'patient';
  const isDoctor = normalizedRole === 'doctor';
  const canEditProfile = isPatient || isDoctor;

  const [targetPhone, setTargetPhone] = useState('9876543210');
  const [phoneLookupInput, setPhoneLookupInput] = useState('9876543210');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const [form, setForm] = useState({
    name: '',
    age: '',
    gender: 'Male',
    bloodType: 'O+',
    pincode: '',
  });
  const [allergyTags, setAllergyTags] = useState([]);
  const [customAllergy, setCustomAllergy] = useState('');

  useEffect(() => {
    if (isPatient && user?.phone) {
      const clean = String(user.phone).trim();
      setTargetPhone(clean);
      setPhoneLookupInput(clean);
    }
  }, [isPatient, user?.phone]);

  const loadPatientProfile = useCallback(
    async (phone) => {
      const cleanPhone = String(phone || '').trim();
      if (!cleanPhone || !canEditProfile) return;
      setLoading(true);
      setError('');
      setSuccessMsg('');
      try {
        const res = await authFetch(
          `${BACKEND_BASE_URL}/api/consultation/records/${encodeURIComponent(cleanPhone)}`
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data?.message || data?.error || `Failed to load profile (${res.status})`);
        }
        const p = data.patient || {};
        setForm({
          name: p.name || (isPatient ? user?.name || '' : ''),
          age: p.age ? String(p.age) : '',
          gender: GENDERS.includes(p.gender) ? p.gender : p.gender || 'Male',
          bloodType: BLOOD_TYPES.includes(p.bloodType) ? p.bloodType : 'N/A',
          pincode: p.pincode ? String(p.pincode) : '',
        });
        setAllergyTags(parseAllergyList(p.allergies));
      } catch (err) {
        setError(err.message || 'Unable to load patient profile.');
      } finally {
        setLoading(false);
      }
    },
    [authFetch, canEditProfile, isPatient, user?.name]
  );

  useEffect(() => {
    if (canEditProfile && targetPhone) {
      loadPatientProfile(targetPhone);
    }
  }, [canEditProfile, targetPhone, loadPatientProfile]);

  const allergiesString = useMemo(() => {
    return allergyTags.length > 0 ? allergyTags.join(', ') : 'None recorded';
  }, [allergyTags]);

  const toggleAllergen = (name) => {
    setSuccessMsg('');
    setAllergyTags((prev) => {
      const exists = prev.some((item) => item.toLowerCase() === name.toLowerCase());
      if (exists) {
        return prev.filter((item) => item.toLowerCase() !== name.toLowerCase());
      }
      return [...prev, name];
    });
  };

  const handleAddCustomAllergy = (e) => {
    if (e) e.preventDefault();
    const cleaned = customAllergy.trim();
    if (!cleaned) return;
    setSuccessMsg('');
    setAllergyTags((prev) => {
      if (prev.some((item) => item.toLowerCase() === cleaned.toLowerCase())) {
        return prev;
      }
      return [...prev, cleaned];
    });
    setCustomAllergy('');
  };

  const handleClearAllergies = () => {
    setSuccessMsg('');
    setAllergyTags([]);
  };

  const saveProfile = async (overrideUpdates = null) => {
    if (!canEditProfile || !targetPhone) return { ok: false, error: 'Sign in required' };

    const cleanPin = String(overrideUpdates?.pincode ?? form.pincode ?? '').trim();
    if (cleanPin && !/^\d{6}$/.test(cleanPin)) {
      setError('Pincode must be a valid 6-digit Indian postal code.');
      return { ok: false, error: 'Invalid 6-digit pincode' };
    }

    setSaving(true);
    setError('');
    setSuccessMsg('');
    try {
      const payload = {
        name: String(overrideUpdates?.name ?? form.name ?? '').trim() || 'Patient',
        age: String(overrideUpdates?.age ?? form.age ?? '').trim(),
        gender: String(overrideUpdates?.gender ?? form.gender ?? '').trim(),
        bloodType: String(overrideUpdates?.bloodType ?? form.bloodType ?? '').trim(),
        pincode: cleanPin,
        allergies: overrideUpdates?.allergies !== undefined ? String(overrideUpdates.allergies) : allergiesString,
      };

      const res = await authFetch(
        `${BACKEND_BASE_URL}/api/consultation/patient/${encodeURIComponent(targetPhone)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.message || data?.error || `Save failed (${res.status})`);
      }

      const saved = data.patient || payload;
      setForm({
        name: saved.name || payload.name,
        age: saved.age || '',
        gender: saved.gender || payload.gender,
        bloodType: saved.bloodType || payload.bloodType,
        pincode: saved.pincode || '',
      });
      setAllergyTags(parseAllergyList(saved.allergies));
      setSuccessMsg('Your details and allergies are saved.');
      return { ok: true, patient: saved };
    } catch (err) {
      setError(err.message || 'Failed to save profile.');
      return { ok: false, error: err.message || 'Failed to save profile' };
    } finally {
      setSaving(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    await saveProfile();
  };

  const handleDemoPatient = async () => {
    setDemoLoading(true);
    setError('');
    try {
      await demoLogin('patient');
    } catch (err) {
      setError(err.message || 'Demo login failed');
    } finally {
      setDemoLoading(false);
    }
  };

  // VACP Bindings
  useVacpEntity({
    id: 'profile.portal',
    kind: 'portal',
    title: 'Patient Profile & Allergy Safety',
    description: 'Manage patient demographics, postal pincode, and recorded drug allergies.',
    edges: [
      { to: 'profile.form.demographics', relation: 'contains' },
      { to: 'profile.panel.allergies', relation: 'contains' },
    ],
  });
  useVacpEntity({
    id: 'profile.form.demographics',
    kind: 'form',
    title: 'Demographics & Pincode Form',
    description: 'Editable name, age, gender, blood group, and 6-digit pincode.',
    domAgentId: 'profile.btn.save',
  });
  useVacpEntity({
    id: 'profile.panel.allergies',
    kind: 'view',
    title: 'Drug Allergy Safety Profile',
    description: 'Allergies cross-checked automatically against prescribed medications.',
    domAgentId: 'profile.input.allergy',
  });

  useVacpState('profilePhone', targetPhone, { bucket: 'selections' });
  useVacpState('allergyCount', allergyTags.length, { bucket: 'summaryMetrics' });
  useVacpState('profilePincode', form.pincode, { bucket: 'params' });

  useVacpAction({
    id: 'profile.save_patient_profile',
    targetRef: 'profile.form.demographics',
    title: 'Save Patient Profile & Allergies',
    description: 'Persist updated demographics and drug allergies to the patient EHR record.',
    risk: 'write',
    domAgentId: 'profile.btn.save',
    enabled: canEditProfile && !saving,
    disabledReason: !canEditProfile ? 'Sign in as a Patient or Doctor to update profile records' : null,
    parametersSchema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        age: { type: 'string' },
        gender: { type: 'string' },
        bloodType: { type: 'string' },
        pincode: { type: 'string' },
        allergies: { type: 'string' },
      },
    },
    handler: async (params) => saveProfile(params),
  });

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <Header />

      <main className="flex-1 max-w-4xl w-full mx-auto px-4 py-8">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-6 border-b border-slate-200 mb-6">
          <div>
            <h1 className="font-display text-3xl font-bold text-slate-900 tracking-tight flex items-center gap-3">
              <User className="w-8 h-8 text-blue-700" />
              My details and allergies
            </h1>
            <p className="mt-3 max-w-2xl rounded-2xl border border-blue-300 bg-blue-50 px-5 py-4 text-lg text-blue-900 leading-relaxed">
              <strong>What to do here:</strong> Check that your details are right and tick any medicines you are allergic to. Then press the green Save button at the bottom. Your doctor will see your allergies and be warned before prescribing.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <Link
              href="/patient/records"
              className="min-h-12 px-5 rounded-xl bg-white hover:bg-slate-100 border border-slate-200 text-lg font-semibold text-slate-900 inline-flex items-center gap-2 transition"
            >
              <FileText className="w-5 h-5 text-blue-700" />
              My records and prescriptions
            </Link>
            <Link
              href="/patient/consultation"
              className="min-h-12 px-5 rounded-xl bg-blue-50 hover:bg-blue-50 border border-blue-300 text-lg font-semibold text-blue-800 inline-flex items-center gap-2 transition"
            >
              <Video className="w-5 h-5" />
              Talk to a doctor
            </Link>
          </div>
        </div>

        {!canEditProfile && (
          <div className="mb-6 p-5 rounded-2xl bg-amber-50 border border-amber-300 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <ShieldAlert className="w-5 h-5 text-amber-800 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-xl font-bold text-amber-900">
                  Please sign in first
                </h2>
                <p className="text-lg text-amber-900 mt-1">
                  Sign in to see and change your details and allergies.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3 shrink-0">
              <button
                type="button"
                disabled={demoLoading}
                onClick={handleDemoPatient}
                className="min-h-12 px-5 rounded-xl bg-amber-700 hover:bg-amber-800 text-white text-lg font-bold transition disabled:opacity-60"
              >
                {demoLoading ? 'Signing in...' : 'Try as a sample patient'}
              </button>
              <Link
                href="/login"
                className="min-h-12 px-5 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-lg font-semibold text-slate-900 inline-flex items-center gap-2 transition"
              >
                Sign In
                <ArrowRight className="w-5 h-5" />
              </Link>
            </div>
          </div>
        )}

        {isDoctor && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (phoneLookupInput.trim()) setTargetPhone(phoneLookupInput.trim());
            }}
            className="mb-6 p-4 rounded-2xl bg-white border border-slate-200 flex flex-wrap items-end gap-3"
          >
            <div className="flex-1 min-w-[220px]">
              <label htmlFor="doctor-patient-phone" className="block text-lg font-semibold text-slate-900 mb-2">
                Patient phone number
              </label>
              <input
                id="doctor-patient-phone"
                type="text"
                value={phoneLookupInput}
                onChange={(e) => setPhoneLookupInput(e.target.value)}
                placeholder="e.g. 9876543210"
                className="w-full min-h-12 px-4 rounded-xl bg-white border border-slate-300 text-lg text-slate-900 font-mono focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-lg font-semibold text-slate-900 inline-flex items-center gap-2 transition"
            >
              <Search className="w-5 h-5" />
              Show this patient
            </button>
          </form>
        )}

        {error && (
          <div role="alert" className="mb-6 p-4 rounded-xl bg-rose-50 border border-rose-300 text-rose-900 text-lg flex items-center gap-2.5">
            <AlertTriangle className="w-5 h-5 text-rose-700 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {successMsg && (
          <div role="status" className="mb-6 p-4 rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-900 text-lg flex items-center gap-2.5">
            <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-6">
          {/* Demographics & Location Card */}
          <section className="bg-white border border-slate-200 rounded-2xl p-6">
            <div className="flex items-center justify-between gap-3 pb-4 border-b border-slate-200 mb-5">
              <div>
                <h2 className="text-2xl font-bold text-slate-900">About you</h2>
                <p className="text-lg text-slate-700 mt-1">
                  Your phone number is <span className="font-mono text-slate-900">{targetPhone}</span>. Your health record is kept under this number.
                </p>
              </div>
              {loading && <Loader2 className="w-5 h-5 text-blue-700 animate-spin" />}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="profile-name" className="block text-lg font-semibold text-slate-900 mb-2">
                  Your full name
                </label>
                <input
                  id="profile-name"
                  type="text"
                  disabled={!canEditProfile || loading}
                  value={form.name}
                  onChange={(e) => {
                    setSuccessMsg('');
                    setForm((prev) => ({ ...prev, name: e.target.value }));
                  }}
                  data-agent-id="profile.input.name"
                  data-agent-action="edit-name"
                  data-agent-risk="write"
                  data-agent-label="Patient Full Name"
                  placeholder="Enter full name"
                  className="w-full min-h-12 px-4 py-2.5 rounded-xl bg-white border border-slate-300 text-lg text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50"
                />
              </div>

              <div>
                <label htmlFor="profile-age" className="block text-lg font-semibold text-slate-900 mb-2">
                  Your age (in years)
                </label>
                <input
                  id="profile-age"
                  type="text"
                  inputMode="numeric"
                  disabled={!canEditProfile || loading}
                  value={form.age}
                  onChange={(e) => {
                    setSuccessMsg('');
                    setForm((prev) => ({ ...prev, age: e.target.value.replace(/[^\d]/g, '').slice(0, 3) }));
                  }}
                  data-agent-id="profile.input.age"
                  data-agent-action="edit-age"
                  data-agent-risk="write"
                  data-agent-label="Patient Age"
                  placeholder="e.g. 24"
                  className="w-full min-h-12 px-4 py-2.5 rounded-xl bg-white border border-slate-300 text-lg text-slate-900 font-mono focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50"
                />
              </div>

              <div>
                <label htmlFor="profile-gender" className="block text-lg font-semibold text-slate-900 mb-2">
                  Gender
                </label>
                <select
                  id="profile-gender"
                  disabled={!canEditProfile || loading}
                  value={form.gender}
                  onChange={(e) => {
                    setSuccessMsg('');
                    setForm((prev) => ({ ...prev, gender: e.target.value }));
                  }}
                  data-agent-id="profile.select.gender"
                  data-agent-action="edit-gender"
                  data-agent-risk="write"
                  data-agent-label="Patient Gender"
                  className="w-full min-h-12 px-4 py-2.5 rounded-xl bg-white border border-slate-300 text-lg text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50"
                >
                  {GENDERS.map((g) => (
                    <option key={g} value={g} className="bg-white">
                      {g}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="profile-blood" className="block text-lg font-semibold text-slate-900 mb-2">
                  Blood group
                </label>
                <select
                  id="profile-blood"
                  disabled={!canEditProfile || loading}
                  value={form.bloodType}
                  onChange={(e) => {
                    setSuccessMsg('');
                    setForm((prev) => ({ ...prev, bloodType: e.target.value }));
                  }}
                  data-agent-id="profile.select.blood-type"
                  data-agent-action="edit-blood-type"
                  data-agent-risk="write"
                  data-agent-label="Patient Blood group"
                  className="w-full min-h-12 px-4 py-2.5 rounded-xl bg-white border border-slate-300 text-lg text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50"
                >
                  {BLOOD_TYPES.map((b) => (
                    <option key={b} value={b} className="bg-white">
                      {b}
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="profile-pincode" className="block text-lg font-semibold text-slate-900 mb-2">
                  Home pincode (6 digits)
                </label>
                <input
                  id="profile-pincode"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  disabled={!canEditProfile || loading}
                  value={form.pincode}
                  onChange={(e) => {
                    setSuccessMsg('');
                    setForm((prev) => ({ ...prev, pincode: e.target.value.replace(/\D/g, '').slice(0, 6) }));
                  }}
                  data-agent-id="profile.input.pincode"
                  data-agent-action="edit-pincode"
                  data-agent-risk="write"
                  data-agent-label="Patient Home Pincode"
                  placeholder="e.g. 560001"
                  className="w-full sm:w-56 min-h-12 px-4 py-2.5 rounded-xl bg-white border border-slate-300 text-lg text-slate-900 font-mono focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50"
                />
                <p className="text-lg text-slate-700 mt-2">
                  We use this to find pharmacies close to your home.
                </p>
              </div>
            </div>
          </section>

          {/* Drug Allergies Card */}
          <section className="bg-white border border-slate-200 rounded-2xl p-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200 mb-5">
              <div>
                <h2 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
                  {allergyTags.length > 0 ? (
                    <AlertTriangle className="w-5 h-5 text-rose-700" />
                  ) : (
                    <ShieldCheck className="w-5 h-5 text-emerald-700" />
                  )}
                  Your medicine allergies
                </h2>
                <p className="text-lg text-slate-700 mt-1">
                  We check every prescription against this list. For example, if you are allergic to Penicillin, your doctor is warned about Amoxicillin too.
                </p>
              </div>
              {allergyTags.length > 0 && (
                <button
                  type="button"
                  disabled={!canEditProfile}
                  onClick={handleClearAllergies}
                  className="min-h-12 px-5 rounded-xl bg-slate-100 hover:bg-slate-200 border border-slate-300 text-lg font-semibold text-slate-900 transition self-start"
                >
                  I have no allergies (clear list)
                </button>
              )}
            </div>

            {/* Active Allergy Tags */}
            <div className="mb-5">
              <div className="text-lg font-semibold text-slate-900 mb-2">My allergies</div>
              {allergyTags.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {allergyTags.map((tag) => (
                    <span
                      key={tag}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-rose-50 border border-rose-300 text-rose-900 text-lg font-semibold"
                    >
                      <span>{tag}</span>
                      <button
                        type="button"
                        disabled={!canEditProfile}
                        onClick={() => toggleAllergen(tag)}
                        aria-label={`Remove ${tag}`}
                        className="inline-flex min-h-8 min-w-8 items-center justify-center text-rose-900 hover:text-slate-900 transition"
                      >
                        <X className="w-5 h-5" />
                      </button>
                    </span>
                  ))}
                </div>
              ) : (
                <div className="inline-flex items-center gap-2 px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-900 text-lg">
                  <ShieldCheck className="w-5 h-5 shrink-0" />
                  <span>No allergies recorded</span>
                </div>
              )}
            </div>

            {/* Quick Common Allergens */}
            <div className="mb-5">
              <div className="text-lg font-semibold text-slate-900 mb-2">Tap any medicine you are allergic to</div>
              <div className="flex flex-wrap gap-2">
                {COMMON_ALLERGENS.map((allergen) => {
                  const selected = allergyTags.some(
                    (t) => t.toLowerCase() === allergen.toLowerCase()
                  );
                  return (
                    <button
                      key={allergen}
                      type="button"
                      disabled={!canEditProfile}
                      onClick={() => toggleAllergen(allergen)}
                      className={`min-h-12 px-4 rounded-xl text-lg font-medium border-2 transition disabled:opacity-50 ${
                        selected
                          ? 'bg-rose-50 border-rose-600 text-rose-900'
                          : 'bg-white border-slate-300 text-slate-800 hover:border-slate-500 hover:text-slate-900'
                      }`}
                    >
                      {selected ? '✓ ' : '+ '}
                      {allergen}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Custom Allergen Input */}
            <div>
              <label htmlFor="custom-allergy-input" className="block text-lg font-semibold text-slate-900 mb-2">
                Another allergy not in the list (optional)
              </label>
              <div className="flex flex-wrap gap-3">
                <input
                  id="custom-allergy-input"
                  type="text"
                  disabled={!canEditProfile || loading}
                  value={customAllergy}
                  onChange={(e) => setCustomAllergy(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddCustomAllergy();
                    }
                  }}
                  data-agent-id="profile.input.allergy"
                  data-agent-action="add-allergy"
                  data-agent-risk="write"
                  data-agent-label="Add Custom Allergy"
                  placeholder="e.g. Metformin, Shellfish, Peanuts"
                  className="flex-1 min-w-[12rem] min-h-12 px-4 py-2.5 rounded-xl bg-white border border-slate-300 text-lg text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50"
                />
                <button
                  type="button"
                  disabled={!canEditProfile || !customAllergy.trim()}
                  onClick={handleAddCustomAllergy}
                  className="px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-lg font-semibold text-slate-900 inline-flex items-center gap-2 transition disabled:opacity-50"
                >
                  <Plus className="w-5 h-5" />
                  Add to list
                </button>
              </div>
            </div>
          </section>

          {/* Save Action Bar */}
          <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
            <span className="text-lg text-slate-700">
              Your changes are kept private and are only seen by you and your doctor.
            </span>
            <button
              type="submit"
              disabled={!canEditProfile || saving || loading}
              data-agent-id="profile.btn.save"
              data-agent-action="save-profile"
              data-agent-risk="write"
              data-agent-label="Save Profile & Allergies"
              className="min-h-12 px-6 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-lg font-semibold inline-flex items-center gap-2 transition disabled:opacity-50"
            >
              {saving ? <Loader2 className="w-5 h-5 animate-spin" /> : <Save className="w-5 h-5" />}
              {saving ? 'Saving...' : 'Save my details'}
            </button>
          </div>
        </form>
      </main>
    </div>
  );
}
