'use client';

import React from 'react';
import Link from 'next/link';
import Header from '@/components/Header';
import {
  Video,
  FileText,
  MessageSquare,
  Building2,
  Stethoscope,
  Package,
  ArrowRight,
  Sparkles,
} from 'lucide-react';

export default function UnifiedPlatformHome() {
  const features = [
    {
      id: 'consultation',
      title: 'Teleconsultation Studio',
      description: 'End-to-end encrypted doctor-to-patient video calls with low-latency STOMP signaling and dual-track audio.',
      icon: Video,
      color: 'bg-blue-600',
      action: 'Start Consultation',
      href: '/patient/consultation',
    },
    {
      id: 'scribe',
      title: 'Ambient AI Scribe',
      description: 'Converts consultation dialogue into structured EHR notes, clinical diagnoses, and 4-tier emergency triage.',
      icon: Stethoscope,
      color: 'bg-emerald-600',
      action: 'Doctor Hub & Queue',
      href: '/doctor/queue',
    },
    {
      id: 'chat',
      title: 'Vernacular Medical AI',
      description: 'Instant clinical guidance supporting English, Romanized Hindi (Hinglish), and Romanized Kannada (Kanglish).',
      icon: MessageSquare,
      color: 'bg-purple-600',
      action: 'Open AI Assistant',
      href: '/patient/chat',
    },
    {
      id: 'records',
      title: 'Medical Records & Rx',
      description: 'Access longitudinal EHR timelines, dynamic vitals, uploaded lab reports, and signed PDF prescriptions.',
      icon: FileText,
      color: 'bg-indigo-600',
      action: 'View Health Records',
      href: '/patient/records',
    },
    {
      id: 'pharmacy',
      title: 'Regional Outbreak Radar',
      description: 'Live disease surveillance monitoring local postal codes for infection surges and warning community pharmacies.',
      icon: Building2,
      color: 'bg-rose-600',
      action: 'Surge Alerts Radar',
      href: '/pharmacy/alerts',
    },
    {
      id: 'inventory',
      title: 'Pharmacy Inventory',
      description: 'Real-time shelf stock management, batch expiry tracking, and automated regional surge deficit restocking.',
      icon: Package,
      color: 'bg-amber-600',
      action: 'Manage Shelf Stock',
      href: '/pharmacy/inventory',
    },
  ];

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 font-sans flex flex-col">
      <Header />

      {/* Hero Section */}
      <section className="py-16 sm:py-24 px-4 sm:px-6 max-w-5xl mx-auto text-center flex-1 flex flex-col justify-center">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-blue-500/10 border border-blue-500/20 text-blue-400 text-xs font-medium mx-auto mb-6">
          <Sparkles className="w-3.5 h-3.5" />
          <span>Unified Telemedicine & Clinical NLP</span>
        </div>

        <h1 className="text-4xl sm:text-5xl lg:text-6xl font-bold text-white tracking-tight leading-tight">
          Smart Telehealth & Clinical AI Intelligence
        </h1>
        <p className="mt-5 text-base sm:text-lg text-slate-300 max-w-2xl mx-auto leading-relaxed">
          Uniting encrypted WebRTC consultations, ambient AI scribing, vernacular patient triage, and regional disease early warning alerts.
        </p>

        {/* Minimal, uncluttered CTAs */}
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Link
            href="/patient/consultation"
            className="px-6 py-3 bg-blue-600 hover:bg-blue-500 text-white rounded-xl font-medium text-sm shadow-sm shadow-blue-600/25 transition inline-flex items-center gap-2"
          >
            Launch Consultation <ArrowRight className="w-4 h-4" />
          </Link>
          <Link
            href="/patient/chat"
            className="px-6 py-3 bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-200 rounded-xl font-medium text-sm transition inline-flex items-center gap-2"
          >
            Vernacular AI Chat
          </Link>
          <Link
            href="/patient/records"
            className="px-6 py-3 bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-200 rounded-xl font-medium text-sm transition inline-flex items-center gap-2"
          >
            Medical Records & Rx
          </Link>
        </div>

        {/* Feature Grid */}
        <div className="mt-16 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 text-left">
          {features.map((f) => {
            const Icon = f.icon;
            return (
              <Link
                key={f.id}
                href={f.href}
                className="group p-5 rounded-2xl bg-slate-900/50 hover:bg-slate-900/80 border border-slate-800 hover:border-slate-700 transition flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-center justify-between mb-3">
                    <div className={`w-9 h-9 rounded-lg ${f.color} flex items-center justify-center text-white shadow-sm`}>
                      <Icon className="w-4 h-4" />
                    </div>
                    <span className="text-xs font-medium text-slate-400 group-hover:text-blue-400 transition inline-flex items-center gap-1">
                      {f.action} <ArrowRight className="w-3 h-3 group-hover:translate-x-0.5 transition-transform" />
                    </span>
                  </div>
                  <h3 className="text-sm font-semibold text-white group-hover:text-blue-300 transition">
                    {f.title}
                  </h3>
                  <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                    {f.description}
                  </p>
                </div>
              </Link>
            );
          })}
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-slate-800/80 py-6 px-6 text-center text-xs text-slate-500">
        Smart Telehealth Platform · Clinical AI Scribe & Regional Pharmacy Surveillance Network
      </footer>
    </div>
  );
}
