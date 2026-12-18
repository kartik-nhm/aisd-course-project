'use client';

import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Header from '@/components/Header';
import { BACKEND_BASE_URL } from '@/lib/runtime-config';
import { useAuth } from '@/lib/auth-context';
import { Search, Phone, MapPin, Loader2, LocateFixed } from 'lucide-react';

const PINCODE_REGEX = /^\d{6}$/;

const TIER_GROUPS = [
  { tier: 1, label: 'Closest to you', hint: 'Same pincode or within ~3 km.' },
  { tier: 2, label: 'Nearby area', hint: 'Same postal district or within ~12 km.' },
  { tier: 3, label: 'Wider region', hint: 'Further out in the region.' },
];

const STATUS_STYLES = {
  'In stock': 'bg-emerald-50 text-emerald-800 border-emerald-300',
  'Low stock': 'bg-amber-50 text-amber-800 border-amber-300',
  'Out of stock': 'bg-red-50 text-red-700 border-red-300',
  'Not listed': 'bg-slate-100 text-slate-700 border-slate-300',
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
  const [locating, setLocating] = useState(false);
  const [locationInfo, setLocationInfo] = useState(null);
  const [locationNotice, setLocationNotice] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const prefilledRef = useRef(false);
  const autoLocatedRef = useRef(false);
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

  const runCoordinateSearch = useCallback(async (lat, lng, meds, fallbackPin = '') => {
    const requestId = ++requestIdRef.current;
    setLoading(true);
    setError('');
    try {
      const query = new URLSearchParams({ lat: String(lat), lng: String(lng) });
      const cleanMeds = String(meds || '').trim();
      if (cleanMeds) query.set('medicines', cleanMeds);
      if (PINCODE_REGEX.test(String(fallbackPin || '').trim())) {
        query.set('pincode', String(fallbackPin).trim());
      }
      const res = await fetch(`${BACKEND_BASE_URL}/api/pharmacy/nearby?${query.toString()}`);
      const data = await res.json().catch(() => ({}));
      if (requestId !== requestIdRef.current) return;
      if (!res.ok) throw new Error(data?.error || 'The pharmacy location search failed.');

      const resolvedPin = PINCODE_REGEX.test(String(data?.pincode || '').trim())
        ? String(data.pincode).trim()
        : '';
      if (resolvedPin) {
        prefilledRef.current = true;
        setPincode(resolvedPin);
      }
      setLocationInfo({
        lat,
        lng,
        resolvedArea: data?.resolvedArea || '',
        resolvedPincode: resolvedPin,
      });
      setLocationNotice('');
      setResult({ ...data, searchedMedicines: cleanMeds });
    } catch (err) {
      if (requestId !== requestIdRef.current) return;
      setResult(null);
      setError(`${err.message || 'The pharmacy location search failed.'} Check your connection and try again.`);
    } finally {
      if (requestId === requestIdRef.current) setLoading(false);
    }
  }, []);

  const requestUserLocation = useCallback(
    ({ medsOverride, auto = false } = {}) => {
      if (typeof window === 'undefined' || !('geolocation' in navigator)) {
        if (!auto) {
          setLocationNotice('Location services are unavailable in this browser. Enter a 6-digit pincode instead.');
        }
        return;
      }

      setLocating(true);
      setError('');
      setLocationNotice('');

      navigator.geolocation.getCurrentPosition(
        (pos) => {
          setLocating(false);
          const { latitude, longitude } = pos.coords || {};
          if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
            runCoordinateSearch(latitude, longitude, medsOverride ?? medicines);
          }
        },
        (geoErr) => {
          setLocating(false);
          if (geoErr?.code === 1) {
            setLocationNotice('Location permission was declined — enter your 6-digit pincode or click Use my location to try again.');
          } else if (geoErr?.code === 3) {
            setLocationNotice('Location request timed out — enter your 6-digit pincode or retry.');
          } else {
            setLocationNotice('Unable to determine your location — enter your 6-digit pincode instead.');
          }
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
      );
    },
    [medicines, runCoordinateSearch]
  );

  // Pre-fill from the signed-in user when no pincode was passed in the link.
  useEffect(() => {
    if (prefilledRef.current || paramPincode) return;
    const userPincode = String(user?.pincode || '').trim();
    if (PINCODE_REGEX.test(userPincode)) {
      prefilledRef.current = true;
      setPincode(userPincode);
    }
  }, [user?.pincode, paramPincode]);

  // Auto-request browser geolocation on initial load if no explicit pincode query parameter was provided.
  useEffect(() => {
    if (paramPincode || autoLocatedRef.current) return;
    autoLocatedRef.current = true;
    requestUserLocation({ medsOverride: paramMedicines, auto: true });
  }, [paramPincode, paramMedicines, requestUserLocation]);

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

    if (locationInfo && (!cleanPin || cleanPin === locationInfo.resolvedPincode)) {
      runCoordinateSearch(locationInfo.lat, locationInfo.lng, medicines, cleanPin);
      return;
    }

    setLocationInfo(null);
    setLocationNotice('');
    if (!PINCODE_REGEX.test(cleanPin)) {
      setError('Enter a 6-digit pincode or click Use my location.');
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
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <Header />
      <main className="flex-1 max-w-4xl w-full mx-auto px-4 py-8">
        <div className="pb-6 border-b border-slate-200 mb-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4 leading-relaxed">
          <div>
            <h1 className="font-display text-3xl font-bold tracking-tight text-slate-900">Find a pharmacy near you</h1>
            <p className="mt-3 max-w-2xl rounded-2xl border border-blue-300 bg-blue-50 px-5 py-4 text-lg text-blue-900 leading-relaxed">
              <strong>What to do here:</strong> Press &quot;Use my location&quot;, or type your 6-digit area code (pincode). You can also type the medicines you need to see which shops have them.
            </p>
          </div>
          <button
            type="button"
            disabled={locating || loading}
            onClick={() => requestUserLocation()}
            data-agent-id="pharmacies.btn.use-location"
            data-agent-action="request-location"
            data-agent-risk="read"
            data-agent-label="Use My Current Location"
            className="min-h-12 px-5 rounded-xl bg-white hover:bg-slate-100 border-2 border-blue-700 text-lg font-semibold text-blue-700 hover:text-blue-800 inline-flex items-center gap-2 transition shrink-0 disabled:opacity-60"
          >
            {locating ? <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" /> : <LocateFixed className="w-5 h-5" aria-hidden="true" />}
            <span>{locating ? 'Finding you...' : 'Use my location'}</span>
          </button>
        </div>

        {(locationInfo || locationNotice) && (
          <div className="mb-5">
            {locationInfo ? (
              <div className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-50 border border-emerald-300 text-lg text-emerald-900">
                <LocateFixed className="w-5 h-5 shrink-0" />
                <span>
                  Using your current location
                  {locationInfo.resolvedArea ? ` (${locationInfo.resolvedArea})` : ''}
                  {locationInfo.resolvedPincode ? ` · Pincode ${locationInfo.resolvedPincode}` : ''}
                </span>
              </div>
            ) : (
              <p className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-lg text-amber-900">
                {locationNotice}
              </p>
            )}
          </div>
        )}

        <form onSubmit={handleSubmit} className="grid gap-4 sm:grid-cols-[12rem_1fr_auto] sm:items-end mb-8" noValidate>
          <div>
            <label htmlFor="pharmacy-pincode" className="block text-lg font-semibold text-slate-900 mb-2">
              Your pincode (6 digits)
            </label>
            <input
              id="pharmacy-pincode"
              type="text"
              inputMode="numeric"
              autoComplete="postal-code"
              maxLength={6}
              value={pincode}
              onChange={(e) => {
                setLocationInfo(null);
                setPincode(e.target.value.replace(/\D/g, ''));
              }}
              aria-invalid={Boolean(error) && !PINCODE_REGEX.test(pincode.trim())}
              aria-describedby={error ? 'pharmacy-error' : undefined}
              data-agent-id="pharmacies.input.pincode"
              data-agent-action="input-pincode"
              data-agent-risk="read"
              data-agent-label="Pharmacy Search Pincode"
              className="w-full min-h-12 px-4 rounded-xl bg-white border border-slate-300 text-lg text-slate-900 font-mono focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            />
          </div>
          <div>
            <label htmlFor="pharmacy-medicines" className="block text-lg font-semibold text-slate-900 mb-2">
              Medicines you need <span className="text-slate-700 font-normal">(optional, separate with commas)</span>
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
              className="w-full min-h-12 px-4 rounded-xl bg-white border border-slate-300 text-lg text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            data-agent-id="pharmacies.btn.search"
            data-agent-action="search-pharmacies"
            data-agent-risk="read"
            data-agent-label="Search Nearby Pharmacies"
            className="min-h-12 px-6 rounded-xl bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-lg font-semibold text-white shadow-sm flex items-center justify-center gap-2 transition focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            {loading ? <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" /> : <Search className="w-5 h-5" aria-hidden="true" />}
            {loading ? 'Searching' : 'Find pharmacies'}
          </button>
        </form>

        <div aria-live="polite">
          {error && (
            <p id="pharmacy-error" role="alert" className="mb-6 rounded-xl border border-red-300 bg-red-50 px-5 py-4 text-lg text-red-800">
              {error}
            </p>
          )}

          {!result && !error && !loading && (
            <p className="rounded-xl border border-slate-200 bg-white px-5 py-6 text-lg text-slate-700">
              {locating
                ? 'Asking your device for your location...'
                : 'Enter your 6-digit pincode or click Use my location to see pharmacies around you.'}
            </p>
          )}

          {result && pharmacies.length === 0 && (
            <div className="rounded-xl border border-slate-200 bg-white px-5 py-6 text-lg text-slate-700">
              <p className="font-medium text-slate-900">No registered pharmacies found near {result.pincode || 'your location'}.</p>
              <p className="mt-1 text-slate-700">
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
                  <h2 id={`tier-${group.tier}`} className="font-display text-2xl font-bold text-slate-900">
                    {group.label}
                  </h2>
                  <p className="text-lg text-slate-700 mb-3">{group.hint}</p>
                  <ul className="space-y-3">
                    {items.map((p, idx) => {
                      const tel = toTelHref(p.phone);
                      return (
                        <li key={`${p.name}-${p.pincode}-${idx}`} className="rounded-2xl border border-slate-200 bg-white p-5">
                          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="font-display text-xl font-bold text-slate-900 break-words">{p.name}</h3>
                                {typeof p.distanceKm === 'number' && (
                                  <span className="inline-flex items-center px-3 py-1 rounded-full text-base font-semibold bg-blue-50 text-blue-700 border border-blue-300">
                                    {p.distanceKm} km away
                                  </span>
                                )}
                              </div>
                              <p className="mt-2 flex items-start gap-2 text-lg text-slate-700">
                                <MapPin className="w-5 h-5 mt-1 shrink-0" aria-hidden="true" />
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
                                className="inline-flex items-center gap-1.5 self-start min-h-12 rounded-xl border-2 border-blue-700 px-5 text-lg font-semibold text-blue-700 hover:bg-blue-50 transition"
                              >
                                <Phone className="w-5 h-5" aria-hidden="true" />
                                Call {p.phone}
                              </a>
                            ) : (
                              <span className="text-lg text-slate-700">No phone number on file</span>
                            )}
                          </div>

                          {hasMedicines && Array.isArray(p.availability) && (
                            <ul className="mt-3 flex flex-wrap gap-2" aria-label={`Medicine availability at ${p.name}`}>
                              {p.availability.map((a) => (
                                <li
                                  key={a.medicine}
                                  className={`rounded-lg border px-3 py-1.5 text-base ${STATUS_STYLES[a.status] || STATUS_STYLES['Not listed']}`}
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
    <Suspense fallback={<div className="min-h-screen bg-slate-50" />}>
      <PharmacyFinder />
    </Suspense>
  );
}
