'use client';

import React, { useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import Header from '@/components/Header';
import { useAuth } from '@/lib/auth-context';
import { ArrowRight, User, Stethoscope, Building2 } from 'lucide-react';

const ROLE_PATHS = [
  {
    id: 'patient',
    who: 'I am a Patient',
    Icon: User,
    summary: 'Talk to a doctor on video, ask health questions, and keep your prescriptions in one place.',
    primary: { label: 'See a doctor', href: '/patient/consultation' },
    others: [
      { label: 'Ask a health question', href: '/patient/chat' },
      { label: 'Nearby pharmacies', href: '/patient/pharmacies' },
      { label: 'My health records', href: '/patient/records' },
    ],
  },
  {
    id: 'doctor',
    who: 'I am a Doctor',
    Icon: Stethoscope,
    summary: 'See your waiting patients. Notes are written for you to check and sign.',
    primary: { label: 'See waiting patients', href: '/doctor/queue' },
    others: [],
  },
  {
    id: 'pharmacist',
    who: 'I am a Pharmacist',
    Icon: Building2,
    summary: 'Get a warning when an illness is spreading in your area, with the medicines to keep in stock.',
    primary: { label: 'See health alerts', href: '/pharmacy/alerts' },
    others: [{ label: 'My medicine stock', href: '/pharmacy/inventory' }],
  },
];

// Where each signed-in role lands. Admins keep the home page, which shows all three areas.
const LANDING_BY_ROLE = {
  patient: '/patient/consultation',
  doctor: '/doctor/queue',
  pharmacist: '/pharmacy/alerts',
};

export default function UnifiedPlatformHome() {
  const router = useRouter();
  const { user, loading } = useAuth() || {};
  const landing = LANDING_BY_ROLE[String(user?.role || '').toLowerCase()] || null;

  useEffect(() => {
    if (!loading && landing) router.replace(landing);
  }, [loading, landing, router]);

  // Avoid flashing the welcome page at someone who is already signed in.
  if (loading || landing) {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
        <Header />
        <main className="flex-1 flex items-center justify-center px-4">
          <p role="status" className="text-xl text-slate-700">
            {landing ? 'Taking you to your page…' : 'Loading…'}
          </p>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <Header />

      <main className="flex-1 w-full max-w-5xl mx-auto px-5 sm:px-8 pt-10 sm:pt-14 pb-16">
        <h1 className="text-3xl sm:text-4xl font-bold text-slate-900 leading-tight">
          Welcome. How can we help you today?
        </h1>
        <p className="mt-4 text-lg text-slate-700 max-w-[60ch]">
          See a doctor by video, get your notes and prescriptions, and help local pharmacies stay ready.
          Choose who you are to begin.
        </p>

        <ul className="mt-10 grid gap-6 md:grid-cols-3">
          {ROLE_PATHS.map((role) => {
            const Icon = role.Icon;
            return (
              <li key={role.id} className="bg-white border border-slate-200 rounded-2xl p-6 flex flex-col">
                <div className="w-14 h-14 rounded-2xl bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center">
                  <Icon className="w-7 h-7" aria-hidden="true" />
                </div>
                <h2 className="mt-4 text-2xl font-bold text-slate-900">{role.who}</h2>
                <p className="mt-2 text-slate-700 flex-1">{role.summary}</p>
                <Link
                  href={role.primary.href}
                  className="mt-6 min-h-12 px-5 text-lg font-semibold rounded-xl bg-blue-700 hover:bg-blue-800 text-white inline-flex items-center justify-center gap-2"
                >
                  {role.primary.label}
                  <ArrowRight className="w-5 h-5" aria-hidden="true" />
                </Link>
                {role.others.map((o) => (
                  <Link
                    key={o.href}
                    href={o.href}
                    className="mt-2 min-h-12 px-5 text-lg font-semibold rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-slate-900 inline-flex items-center justify-center"
                  >
                    {o.label}
                  </Link>
                ))}
              </li>
            );
          })}
        </ul>

        <div className="mt-10 bg-white border border-slate-200 rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-slate-900">Already have an account?</h2>
            <p className="text-slate-700">Sign in to continue, or create a new account.</p>
          </div>
          <div className="flex flex-col sm:flex-row gap-3">
            <Link
              href="/login"
              className="min-h-12 px-5 text-lg font-semibold rounded-xl bg-blue-700 hover:bg-blue-800 text-white inline-flex items-center justify-center"
            >
              Sign in
            </Link>
            <Link
              href="/signup"
              className="min-h-12 px-5 text-lg font-semibold rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-slate-900 inline-flex items-center justify-center"
            >
              Create account
            </Link>
          </div>
        </div>
      </main>

      <footer className="border-t border-slate-200 py-6 px-6 text-center text-base text-slate-700">
        Smart Telehealth Platform
      </footer>
    </div>
  );
}
