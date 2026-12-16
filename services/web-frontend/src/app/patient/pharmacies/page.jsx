'use client';

import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Header from '@/components/Header';
import { BACKEND_BASE_URL } from '@/lib/runtime-config';
import { useAuth } from '@/lib/auth-context';
import { Search, Phone, MapPin, Loader2 } from 'lucide-react';

const PINCODE_REGEX = /^\d{6}$/;

const TIER_GROUPS = [
  { tier: 1, label: 'Same pincode', hint: 'In your own pincode.' },
  { tier: 2, label: 'Nearby area', hint: 'Same postal district, a different pincode.' },
  { tier: 3, label: 'Wider region', hint: 'Same region, further out.' },
];

const STATUS_STYLES = {
  'In stock': 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  'Low stock': 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  'Out of stock': 'bg-red-500/15 text-red-300 border-red-500/30',
  'Not listed': 'bg-slate-800 text-slate-300 border-slate-700',
};

function toTelHref(phone) {
  const cleaned = String(phone || '').replace(/[^\d+]/g, '');
  return cleaned ? `tel:${cleaned}` : '';
}

function PharmacyFinder() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user } = useAuth();

  const paramPincode = (searchParams.get('pincode') || '').trim();
  const paramMedicines = searchParams.get('medicines') || '';

  const [pincode, setPincode] = useState(paramPincode);
  const [medicines, setMedicines] = useState(paramMedicines);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const prefilledRef = useRef(false);
  const requestIdRef = useRef(0);

  const runSearch = useCallback(async (pin, meds) => {
    const cleanPin = String(pin || '').trim();
    if (!PINCODE_REGEX.test(cleanPin)) {
      setError('Enter a 6-digit pincode, for example the one on your address.');
      setResult(null);
      return;
    }
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setError('');
    try {
      const query = new URLSearchParams({ pincode: cleanPin });
      const cleanMeds = String(meds || '').trim();
      if (cleanMeds) query.set('medicines', cleanMeds);
      const res = await fetch(`${BACKEND_BASE_URL}/api/pharmacy/nearby?${query.toString()}`);
      const data = await res.json().catch(() => ({}));
      if (requestId !== requestIdRef.current) return;
      if (!res.ok) throw new Error(data?.error || 'The pharmacy search failed.');
      setResult({ ...data, searchedMedicines: cleanMeds });
    } catch (err) {
      if (requestId !== requestIdRef.current) return;
      setResult(null);
      setError(`${err.message || 'The pharmacy search failed.'} Check your connection and try again.`);
    } finally {
      if (requestId === requestIdRef.current) setLoading(false);
    }
  }, []);

  // Pre-fill from the signed-in user when no pincode was passed in the link.
  useEffect(() => {
    if (prefilledRef.current || paramPincode) return;
    const userPincode = String(user?.pincode || '').trim();
    if (PINCODE_REGEX.test(userPincode)) {
      prefilledRef.current = true;
      setPincode(userPincode);
    }
  }, [user?.pincode, paramPincode]);

  // Run once for links such as /patient/pharmacies?pincode=560038&medicines=ORS
  useEffect(() => {
    if (PINCODE_REGEX.test(paramPincode)) {
      prefilledRef.current = true;
      runSearch(paramPincode, paramMedicines);
    }
  }, [paramPincode, paramMedicines, runSearch]);

  const handleSubmit = (event) => {
    event.preventDefault();
    const cleanPin = pincode.trim();
    if (!PINCODE_REGEX.test(cleanPin)) {
      setError('Enter a 6-digit pincode, for example the one on your address.');
      setResult(null);
      return;
    }
    const query = new URLSearchParams({ pincode: cleanPin });
    if (medicines.trim()) query.set('medicines', medicines.trim());
    const target = `/patient/pharmacies?${query.toString()}`;
    const current = `/patient/pharmacies?${searchParams.toString()}`;
    if (target === current) {
      runSearch(cleanPin, medicines);
    } else {
      router.replace(target);
    }
  };

  const pharmacies = Array.isArray(result?.pharmacies) ? result.pharmacies : [];
  const hasMedicines = Boolean(result?.searchedMedicines);

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <Header />
      <main className="flex-1 max-w-4xl w-full mx-auto px-4 py-8">
        <div className="pb-6 border-b border-slate-800 mb-6">
          <h1 className="font-display text-2xl font-bold tracking-tight text-white">Find a pharmacy near you</h1>
          <p className="text-sm text-slate-400 mt-1 max-w-2xl leading-relaxed">
            Pharmacies are ordered by how close their pincode is to yours. Add medicine names to see which ones are in stock.
            Call the pharmacy to confirm before you go.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="grid gap-4 sm:grid-cols-[10rem_1fr_auto] sm:items-end mb-8" noValidate>
          <div>
            <label htmlFor="pharmacy-pincode" className="block text-sm font-medium text-slate-300 mb-1">
              Pincode
            </label>
            <input
              id="pharmacy-pincode"
              type="text"
              inputMode="numeric"
              autoComplete="postal-code"
              maxLength={6}
              value={pincode}
              onChange={(e) => setPincode(e.target.value.replace(/\D/g, ''))}
              aria-invalid={Boolean(error) && !PINCODE_REGEX.test(pincode.trim())}
              aria-describedby={error ? 'pharmacy-error' : undefined}
              data-agent-id="pharmacies.input.pincode"
              data-agent-action="input-pincode"
              data-agent-risk="read"
              data-agent-label="Pharmacy Search Pincode"
              className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-sm text-white font-mono focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            />
          </div>
          <div>
            <label htmlFor="pharmacy-medicines" className="block text-sm font-medium text-slate-300 mb-1">
              Medicines <span className="text-slate-500 font-normal">(optional, separate with commas)</span>
            </label>
            <input
              id="pharmacy-medicines"
              type="text"
              value={medicines}
              onChange={(e) => setMedicines(e.target.value)}
              data-agent-id="pharmacies.input.medicines"
              data-agent-action="input-medicines"
              data-agent-risk="read"
              data-agent-label="Pharmacy Search Medicines"
              className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-sm text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            data-agent-id="pharmacies.btn.search"
            data-agent-action="search-pharmacies"
            data-agent-risk="read"
            data-agent-label="Search Nearby Pharmacies"
            className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-60 text-sm font-semibold text-white shadow-sm flex items-center justify-center gap-2 transition focus-visible:ring-2 focus-visible:ring-blue-300"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Search className="w-4 h-4" aria-hidden="true" />}
            {loading ? 'Searching' : 'Search'}
          </button>
        </form>

        <div aria-live="polite">
          {error && (
            <p id="pharmacy-error" role="alert" className="mb-6 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-300">
              {error}
            </p>
          )}

          {!result && !error && !loading && (
            <p className="rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-6 text-sm text-slate-400">
              Enter your 6-digit pincode and choose Search to see pharmacies around you.
            </p>
          )}

          {result && pharmacies.length === 0 && (
            <div className="rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-6 text-sm text-slate-300">
              <p className="font-medium text-white">No registered pharmacies found near {result.pincode}.</p>
              <p className="mt-1 text-slate-400">
                Try the pincode of a neighbouring area, or check that you typed it correctly.
              </p>
            </div>
          )}
        </div>

        {result && pharmacies.length > 0 && (
          <div className="space-y-8">
            {TIER_GROUPS.map((group) => {
              const items = pharmacies.filter((p) => p.tier === group.tier);
              if (!items.length) return null;
              return (
                <section key={group.tier} aria-labelledby={`tier-${group.tier}`}>
                  <h2 id={`tier-${group.tier}`} className="font-display text-lg font-semibold text-white">
                    {group.label}
                  </h2>
                  <p className="text-xs text-slate-500 mb-3">{group.hint}</p>
                  <ul className="space-y-3">
                    {items.map((p, idx) => {
                      const tel = toTelHref(p.phone);
                      return (
                        <li key={`${p.name}-${p.pincode}-${idx}`} className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4">
                          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
                            <div className="min-w-0">
                              <h3 className="font-display text-base font-semibold text-white break-words">{p.name}</h3>
                              <p className="mt-1 flex items-start gap-1.5 text-sm text-slate-400">
                                <MapPin className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
                                <span className="break-words">
                                  {p.address ? `${p.address}, ` : ''}
                                  {p.pincode}
                                </span>
                              </p>
                            </div>
                            {tel ? (
                              <a
                                href={tel}
                                data-agent-id={`pharmacies.link.call.${idx}.${p.pincode}`}
                                data-agent-action="call-pharmacy"
                                data-agent-risk="read"
                                data-agent-label={`Call ${p.name}`}
                                className="inline-flex items-center gap-1.5 self-start rounded-xl border border-slate-700 px-3 py-2 text-sm font-medium text-blue-300 hover:bg-slate-800 transition"
                              >
                                <Phone className="w-4 h-4" aria-hidden="true" />
                                {p.phone}
                              </a>
                            ) : (
                              <span className="text-sm text-slate-500">No phone number on file</span>
                            )}
                          </div>

                          {hasMedicines && Array.isArray(p.availability) && (
                            <ul className="mt-3 flex flex-wrap gap-2" aria-label={`Medicine availability at ${p.name}`}>
                              {p.availability.map((a) => (
                                <li
                                  key={a.medicine}
                                  className={`rounded-lg border px-2.5 py-1 text-xs ${STATUS_STYLES[a.status] || STATUS_STYLES['Not listed']}`}
                                >
                                  <span className="font-medium">{a.medicine}</span>: {a.status}
                                </li>
                              ))}
                            </ul>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}

export default function PatientPharmaciesPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-slate-950" />}>
      <PharmacyFinder />
    </Suspense>
  );
}
