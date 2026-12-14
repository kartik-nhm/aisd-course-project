import React from 'react';
import Link from 'next/link';
import { FileQuestion, Home, Stethoscope, FileText } from 'lucide-react';

export default function NotFound() {
  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center px-4">
      <div className="max-w-lg w-full bg-slate-900 border border-slate-800 rounded-3xl p-8 text-center shadow-xl">
        <div className="w-14 h-14 rounded-2xl bg-blue-500/10 border border-blue-500/30 text-blue-400 flex items-center justify-center mx-auto mb-4">
          <FileQuestion className="w-7 h-7" />
        </div>
        <span className="text-xs font-mono uppercase tracking-widest text-blue-400">Error 404</span>
        <h1 className="text-2xl font-bold text-white mt-1">Page Not Found</h1>
        <p className="text-sm text-slate-400 mt-2 leading-relaxed">
          The requested telehealth route does not exist or has been moved.
        </p>

        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <Link
            href="/"
            className="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-2 transition"
          >
            <Home className="w-3.5 h-3.5" />
            Platform Overview
          </Link>
          <Link
            href="/patient/records"
            className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-2 transition"
          >
            <FileText className="w-3.5 h-3.5" />
            Patient Records
          </Link>
          <Link
            href="/doctor/queue"
            className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-2 transition"
          >
            <Stethoscope className="w-3.5 h-3.5" />
            Doctor Hub
          </Link>
        </div>
      </div>
    </div>
  );
}
