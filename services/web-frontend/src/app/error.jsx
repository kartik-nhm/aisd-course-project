'use client';

import React from 'react';
import Link from 'next/link';
import { AlertTriangle, RefreshCw, Home } from 'lucide-react';

export default function GlobalError({ error, reset }) {
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex items-center justify-center px-4 py-10">
      <div className="max-w-xl w-full bg-white border border-slate-200 rounded-2xl p-8 text-center shadow-sm">
        <div className="w-16 h-16 rounded-2xl bg-red-50 border border-red-300 text-red-700 flex items-center justify-center mx-auto mb-4">
          <AlertTriangle className="w-8 h-8" aria-hidden="true" />
        </div>
        <h1 className="text-3xl font-bold text-slate-900">Something went wrong</h1>
        <p className="text-lg text-slate-700 mt-3">
          {error?.message || 'An unexpected problem happened. Please try again.'}
        </p>

        <div className="mt-8 flex flex-col gap-3">
          <button
            type="button"
            onClick={() => reset?.()}
            className="min-h-12 px-5 text-lg font-semibold rounded-xl bg-blue-700 hover:bg-blue-800 text-white inline-flex items-center justify-center gap-2"
          >
            <RefreshCw className="w-5 h-5" aria-hidden="true" />
            Try again
          </button>
          <Link
            href="/"
            className="min-h-12 px-5 text-lg font-semibold rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-slate-900 inline-flex items-center justify-center gap-2"
          >
            <Home className="w-5 h-5" aria-hidden="true" />
            Back to home
          </Link>
        </div>
      </div>
    </div>
  );
}
