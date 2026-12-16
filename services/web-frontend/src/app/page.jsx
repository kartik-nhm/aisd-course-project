'use client';

import React from 'react';
import Link from 'next/link';
import Header from '@/components/Header';
import { ArrowUpRight, Check } from 'lucide-react';

const ROLE_PATHS = [
  {
    id: 'patient',
    who: 'Patient',
    summary: 'See a doctor on video, ask the symptom chatbot in English, Hinglish or Kanglish, and keep your prescriptions in one place.',
    primary: { label: 'Start a consultation', href: '/patient/consultation' },
    others: [
      { label: 'Ask the chatbot', href: '/patient/chat' },
      { label: 'Open my records', href: '/patient/records' },
    ],
  },
  {
    id: 'doctor',
    who: 'Doctor',
    summary: 'Work through the patient queue while the scribe turns the conversation into a structured note you review and sign.',
    primary: { label: 'Open the queue', href: '/doctor/queue' },
    others: [],
  },
  {
    id: 'pharmacist',
    who: 'Pharmacist',
    summary: 'Get warned when a disease is rising in your pincode, with the medicines to stock, and track what is on your shelves.',
    primary: { label: 'View outbreak alerts', href: '/pharmacy/alerts' },
    others: [{ label: 'Manage stock', href: '/pharmacy/inventory' }],
  },
];

const EXAMPLE_STOCK_LIST = [
  'Paracetamol 650mg',
  'ORS Electral Sachets',
  'Papaya Leaf Extract',
  'IV Fluids (Normal Saline)',
];

export default function UnifiedPlatformHome() {
  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <Header />

      <main className="flex-1 w-full max-w-6xl mx-auto px-5 sm:px-8 pt-14 sm:pt-20 pb-20">
        <div className="grid lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] gap-14 lg:gap-20 items-start">
          {/* Left: what it is, then where to go */}
          <div>
            <h1 className="text-3xl sm:text-4xl lg:text-[2.9rem] font-semibold text-white leading-[1.1]">
              See a doctor, understand your symptoms, and keep local pharmacies stocked.
            </h1>
            <p className="mt-6 text-lg text-slate-300 leading-relaxed max-w-[56ch]">
              One platform for video consultations, automatic clinical notes, and an early warning when a disease
              is rising in your pincode.
            </p>

            <ul className="mt-12 divide-y divide-slate-800 border-y border-slate-800">
              {ROLE_PATHS.map((role) => (
                <li key={role.id} className="py-6">
                  <Link
                    href={role.primary.href}
                    className="group grid sm:grid-cols-[7.5rem_1fr] gap-x-6 gap-y-1"
                  >
                    <span className="font-display text-xl font-semibold text-white group-hover:text-blue-300 transition-colors">
                      {role.who}
                    </span>
                    <span>
                      <span className="block text-slate-300 leading-relaxed max-w-[56ch]">{role.summary}</span>
                      <span className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-blue-300 group-hover:text-blue-200">
                        {role.primary.label}
                        <ArrowUpRight className="w-4 h-4" aria-hidden="true" />
                      </span>
                    </span>
                  </Link>
                  {role.others.length > 0 && (
                    <div className="sm:pl-[calc(7.5rem+1.5rem)] mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm">
                      {role.others.map((o) => (
                        <Link key={o.href} href={o.href} className="text-slate-400 hover:text-white underline underline-offset-4 decoration-slate-700 hover:decoration-slate-400">
                          {o.label}
                        </Link>
                      ))}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>

          {/* Right: the alert a pharmacy receives (illustrative) */}
          <aside aria-label="Example pharmacy alert" className="lg:pt-3">
            <p className="text-sm text-slate-400 mb-3">What a pharmacy receives. Example data.</p>
            <div className="slip-in slip-edge bg-slate-100 text-slate-900 rounded-t-2xl px-6 pt-6 pb-10 shadow-xl shadow-black/40">
              <div className="flex items-baseline justify-between gap-4">
                <h2 className="font-display text-2xl font-semibold text-slate-950">Dengue</h2>
                <span className="inline-flex items-center rounded-md bg-amber-200 text-amber-950 text-xs font-semibold px-2 py-1">
                  Elevated
                </span>
              </div>
              <p className="mt-1 text-sm text-slate-600">Pincode 560038, Indira Nagar</p>

              <dl className="mt-5 grid grid-cols-2 gap-4 border-y border-slate-300 py-4">
                <div>
                  <dt className="text-xs text-slate-600">People asking</dt>
                  <dd className="font-display text-3xl font-semibold text-slate-950 tabular-nums">5</dd>
                </div>
                <div>
                  <dt className="text-xs text-slate-600">In the last</dt>
                  <dd className="font-display text-3xl font-semibold text-slate-950 tabular-nums">24 h</dd>
                </div>
              </dl>

              <p className="mt-5 text-sm font-semibold text-slate-950">Medicines to stock</p>
              <ul className="mt-2 space-y-2">
                {EXAMPLE_STOCK_LIST.map((med) => (
                  <li key={med} className="flex items-center gap-2.5 text-sm text-slate-800">
                    <span className="grid place-items-center w-4 h-4 rounded-sm border border-slate-500 bg-white">
                      <Check className="w-3 h-3 text-blue-700" aria-hidden="true" />
                    </span>
                    {med}
                  </li>
                ))}
              </ul>
            </div>
          </aside>
        </div>
      </main>

      <footer className="border-t border-slate-800 py-6 px-6 text-center text-sm text-slate-500">
        Smart Telehealth Platform
      </footer>
    </div>
  );
}
