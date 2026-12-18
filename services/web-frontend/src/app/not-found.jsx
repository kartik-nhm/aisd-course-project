import React from 'react';
import Link from 'next/link';
import { FileQuestion, Home, Stethoscope, FileText } from 'lucide-react';

export default function NotFound() {
  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex items-center justify-center px-4 py-10">
      <div className="max-w-xl w-full bg-white border border-slate-200 rounded-2xl p-8 text-center shadow-sm">
        <div className="w-16 h-16 rounded-2xl bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center mx-auto mb-4">
          <FileQuestion className="w-8 h-8" aria-hidden="true" />
        </div>
        <h1 className="text-3xl sm:text-4xl font-bold text-slate-900">We could not find that page</h1>
        <p className="text-lg text-slate-700 mt-3">
          The page may have moved. Please choose where you would like to go.
        </p>

        <div className="mt-8 flex flex-col gap-3">
          <Link
            href="/"
            className="min-h-12 px-5 text-lg font-semibold rounded-xl bg-blue-700 hover:bg-blue-800 text-white inline-flex items-center justify-center gap-2"
          >
            <Home className="w-5 h-5" aria-hidden="true" />
            Go to the home page
          </Link>
          <Link
            href="/patient/records"
            className="min-h-12 px-5 text-lg font-semibold rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-slate-900 inline-flex items-center justify-center gap-2"
          >
            <FileText className="w-5 h-5" aria-hidden="true" />
            My health records
          </Link>
          <Link
            href="/doctor/queue"
            className="min-h-12 px-5 text-lg font-semibold rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-slate-900 inline-flex items-center justify-center gap-2"
          >
            <Stethoscope className="w-5 h-5" aria-hidden="true" />
            Doctor patient list
          </Link>
        </div>
      </div>
    </div>
  );
}
