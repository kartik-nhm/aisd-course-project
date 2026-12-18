'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import Header from '@/components/Header';
import { useAuth } from '@/lib/auth-context';
import { BACKEND_BASE_URL } from '@/lib/runtime-config';
import {
  LogIn,
  Mail,
  Lock,
  ShieldCheck,
  User,
  Stethoscope,
  Building2,
  KeyRound,
  CheckCircle2,
  AlertCircle,
  ArrowRight,
} from 'lucide-react';

function getRoleRedirect(roleStr) {
  const r = String(roleStr || '').toLowerCase();
  if (r.includes('doctor') || r === '02') return '/doctor/queue';
  if (r.includes('pharmacist') || r === '03') return '/pharmacy/inventory';
  return '/patient/records';
}

export default function LoginPage() {
  const router = useRouter();
  const { login, demoLogin } = useAuth();

  const [activeTab, setActiveTab] = useState('password'); // 'password' | 'otp'
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [demoLoading, setDemoLoading] = useState(null);
  const [error, setError] = useState('');

  // OTP state
  const [otpEmail, setOtpEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [otpLoading, setOtpLoading] = useState(false);
  const [otpStatus, setOtpStatus] = useState({ type: '', message: '' });

  const redirectAfterAuth = (userRole) => {
    const params = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    const redirectPath = params?.get('redirect');
    router.push(redirectPath || getRoleRedirect(userRole));
  };

  const handlePasswordLogin = async (e) => {
    e.preventDefault();
    setError('');
    if (!email.trim() || !password) {
      setError('Please enter both email and password.');
      return;
    }
    setSubmitting(true);
    try {
      const data = await login(email.trim(), password, role || undefined);
      redirectAfterAuth(data?.user?.role || role);
    } catch (err) {
      setError(err.message || 'Email or password is not correct. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDemoLogin = async (demoRole) => {
    setError('');
    setDemoLoading(demoRole);
    try {
      const data = await demoLogin(demoRole);
      redirectAfterAuth(data?.user?.role || demoRole);
    } catch (err) {
      setError(err.message || 'Could not sign in to the demo account. Please try again.');
    } finally {
      setDemoLoading(null);
    }
  };

  const handleSendOtp = async (e) => {
    e.preventDefault();
    setOtpStatus({ type: '', message: '' });
    if (!otpEmail.trim()) {
      setOtpStatus({ type: 'error', message: 'Please enter your email address.' });
      return;
    }
    setOtpLoading(true);
    try {
      const res = await fetch(`${BACKEND_BASE_URL}/api/auth/otp/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: otpEmail.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Could not send the code. Please try again.');
      setOtpSent(true);
      setOtpStatus({
        type: 'success',
        message: 'We sent a code to your email. Please check your inbox.',
      });
    } catch (err) {
      setOtpStatus({ type: 'error', message: err.message });
    } finally {
      setOtpLoading(false);
    }
  };

  const handleVerifyOtp = async (e) => {
    e.preventDefault();
    setOtpStatus({ type: '', message: '' });
    if (!otpEmail.trim() || !otpCode.trim()) {
      setOtpStatus({ type: 'error', message: 'Please enter your email and the 6-digit code.' });
      return;
    }
    setOtpLoading(true);
    try {
      const res = await fetch(`${BACKEND_BASE_URL}/api/auth/otp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: otpEmail.trim(), otp: otpCode.trim() }),
      });
      const data = await res.json();
      if (!res.ok || !data.valid) {
        throw new Error(data?.error || 'Invalid or expired verification code');
      }
      setOtpStatus({
        type: 'success',
        message: 'Code accepted. You can now sign in with your password.',
      });
      setEmail(otpEmail.trim());
    } catch (err) {
      setOtpStatus({ type: 'error', message: err.message });
    } finally {
      setOtpLoading(false);
    }
  };

  const tabClass = (on) =>
    `min-h-12 px-3 rounded-lg text-lg font-semibold ${
      on ? 'bg-blue-700 text-white' : 'bg-white text-slate-900 border border-slate-300 hover:bg-slate-100'
    }`;

  const demoBtn = 'w-full min-h-16 p-4 rounded-xl bg-white hover:bg-slate-100 border-2 border-slate-300 text-left flex items-center justify-between gap-3 disabled:opacity-60';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <Header />

      <main className="flex-1 flex items-center justify-center px-4 py-10">
        <div className="max-w-5xl w-full grid grid-cols-1 lg:grid-cols-5 gap-6">
          {/* Left: Auth Card */}
          <div className="lg:col-span-3 bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-sm">
            <div className="flex items-start justify-between gap-4 mb-6">
              <div>
                <h1 className="text-3xl sm:text-4xl font-bold text-slate-900">Sign in</h1>
                <p className="text-lg text-slate-700 mt-2">
                  Enter your email and password to see your records, patients, or pharmacy.
                </p>
              </div>
              <div className="w-12 h-12 shrink-0 rounded-xl bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center">
                <LogIn className="w-6 h-6" aria-hidden="true" />
              </div>
            </div>

            {/* Tab Switcher */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-6">
              <button type="button" onClick={() => setActiveTab('password')} aria-pressed={activeTab === 'password'} className={tabClass(activeTab === 'password')}>
                Sign in with password
              </button>
              <button type="button" onClick={() => setActiveTab('otp')} aria-pressed={activeTab === 'otp'} className={tabClass(activeTab === 'otp')}>
                Get a code by email
              </button>
            </div>

            {error && (
              <div role="alert" className="mb-5 p-4 rounded-xl bg-red-50 border border-red-300 text-red-900 text-base font-medium flex items-center gap-3">
                <AlertCircle className="w-6 h-6 shrink-0 text-red-700" aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            {activeTab === 'password' ? (
              <form onSubmit={handlePasswordLogin} className="space-y-5">
                <div>
                  <label htmlFor="login-email" className="block text-lg font-semibold text-slate-900 mb-2">
                    Email address
                  </label>
                  <div className="relative">
                    <Mail className="w-5 h-5 text-slate-600 absolute left-4 top-1/2 -translate-y-1/2" aria-hidden="true" />
                    <input
                      id="login-email"
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.org"
                      required
                      className="w-full pl-12 pr-4 min-h-12 py-2 rounded-xl bg-white border-2 border-slate-300 text-lg text-slate-900 placeholder-slate-600 focus:outline-none focus:border-blue-700"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="login-password" className="block text-lg font-semibold text-slate-900 mb-2">
                    Password
                  </label>
                  <div className="relative">
                    <Lock className="w-5 h-5 text-slate-600 absolute left-4 top-1/2 -translate-y-1/2" aria-hidden="true" />
                    <input
                      id="login-password"
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Your password"
                      required
                      className="w-full pl-12 pr-4 min-h-12 py-2 rounded-xl bg-white border-2 border-slate-300 text-lg text-slate-900 placeholder-slate-600 focus:outline-none focus:border-blue-700"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="login-role" className="block text-lg font-semibold text-slate-900 mb-2">
                    I am a <span className="text-slate-700 font-normal">(optional)</span>
                  </label>
                  <select
                    id="login-role"
                    value={role}
                    onChange={(e) => setRole(e.target.value)}
                    className="w-full px-4 min-h-12 py-2 rounded-xl bg-white border-2 border-slate-300 text-lg text-slate-900 focus:outline-none focus:border-blue-700"
                  >
                    <option value="">Not sure (find it for me)</option>
                    <option value="01">Patient</option>
                    <option value="02">Doctor</option>
                    <option value="03">Pharmacist</option>
                  </select>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full min-h-12 px-5 text-lg font-semibold rounded-xl bg-blue-700 hover:bg-blue-800 text-white flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  <span>{submitting ? 'Signing in...' : 'Sign in'}</span>
                  <ArrowRight className="w-5 h-5" aria-hidden="true" />
                </button>
              </form>
            ) : (
              <div className="space-y-5">
                {otpStatus.message && (
                  <div
                    role="alert"
                    className={`p-4 rounded-xl border text-base font-medium flex items-center gap-3 ${
                      otpStatus.type === 'success'
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                        : 'bg-red-50 border-red-300 text-red-900'
                    }`}
                  >
                    {otpStatus.type === 'success' ? (
                      <CheckCircle2 className="w-6 h-6 shrink-0 text-emerald-700" aria-hidden="true" />
                    ) : (
                      <AlertCircle className="w-6 h-6 shrink-0 text-red-700" aria-hidden="true" />
                    )}
                    <span>{otpStatus.message}</span>
                  </div>
                )}

                <form onSubmit={handleSendOtp} className="space-y-3">
                  <label htmlFor="otp-email" className="block text-lg font-semibold text-slate-900 mb-2">
                    Your email address
                  </label>
                  <input
                    id="otp-email"
                    type="email"
                    value={otpEmail}
                    onChange={(e) => setOtpEmail(e.target.value)}
                    placeholder="you@example.org"
                    required
                    className="w-full px-4 min-h-12 py-2 rounded-xl bg-white border-2 border-slate-300 text-lg text-slate-900 placeholder-slate-600 focus:outline-none focus:border-blue-700"
                  />
                  <button
                    type="submit"
                    disabled={otpLoading}
                    className="w-full min-h-12 px-5 text-lg font-semibold rounded-xl bg-blue-700 hover:bg-blue-800 text-white disabled:opacity-60"
                  >
                    {otpLoading ? 'Sending...' : otpSent ? 'Send the code again' : 'Send me a code'}
                  </button>
                </form>

                <form onSubmit={handleVerifyOtp} className="space-y-3 pt-5 border-t border-slate-200">
                  <label htmlFor="otp-code" className="block text-lg font-semibold text-slate-900 mb-2">
                    6-digit code from your email
                  </label>
                  <div className="relative">
                    <KeyRound className="w-5 h-5 text-slate-600 absolute left-4 top-1/2 -translate-y-1/2" aria-hidden="true" />
                    <input
                      id="otp-code"
                      type="text"
                      inputMode="numeric"
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value)}
                      placeholder="123456"
                      maxLength={6}
                      className="w-full pl-12 pr-4 min-h-12 py-2 rounded-xl bg-white border-2 border-slate-300 text-lg text-slate-900 placeholder-slate-600 focus:outline-none focus:border-blue-700 tracking-widest"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={otpLoading}
                    className="w-full min-h-12 px-5 text-lg font-semibold rounded-xl bg-blue-700 hover:bg-blue-800 text-white disabled:opacity-60"
                  >
                    Check my code
                  </button>
                </form>
              </div>
            )}

            <div className="mt-6 pt-5 border-t border-slate-200 flex flex-col gap-3 text-lg text-slate-700">
              <span>New here?</span>
              <Link href="/signup" className="w-full min-h-12 px-5 text-lg font-semibold rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-blue-800 inline-flex items-center justify-center">
                Create an account
              </Link>
            </div>
          </div>

          {/* Right: demo accounts */}
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-2xl p-6">
            <div className="flex items-center gap-2 text-base font-semibold text-emerald-900 mb-2">
              <ShieldCheck className="w-5 h-5" aria-hidden="true" />
              <span>Just looking around?</span>
            </div>
            <h2 className="text-2xl font-bold text-slate-900">Try a demo account</h2>
            <p className="text-base text-slate-700 mt-2">
              Press one button to sign in with a sample account. No sign-up needed.
            </p>

            <div className="mt-5 space-y-3">
              <button type="button" disabled={Boolean(demoLoading)} onClick={() => handleDemoLogin('patient')} className={demoBtn}>
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-xl bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center shrink-0">
                    <User className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div>
                    <div className="text-lg font-bold text-slate-900">Patient: Kartik</div>
                    <div className="text-base text-slate-700">Records, lab results, health chat</div>
                  </div>
                </div>
                <span className="text-base text-blue-800 font-semibold whitespace-nowrap">
                  {demoLoading === 'patient' ? 'Signing in...' : 'Open'}
                </span>
              </button>

              <button type="button" disabled={Boolean(demoLoading)} onClick={() => handleDemoLogin('doctor')} className={demoBtn}>
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-800 flex items-center justify-center shrink-0">
                    <Stethoscope className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div>
                    <div className="text-lg font-bold text-slate-900">Doctor: Dr. Priya</div>
                    <div className="text-base text-slate-700">Patient list, notes, prescriptions</div>
                  </div>
                </div>
                <span className="text-base text-blue-800 font-semibold whitespace-nowrap">
                  {demoLoading === 'doctor' ? 'Signing in...' : 'Open'}
                </span>
              </button>

              <button type="button" disabled={Boolean(demoLoading)} onClick={() => handleDemoLogin('pharmacist')} className={demoBtn}>
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 flex items-center justify-center shrink-0">
                    <Building2 className="w-5 h-5" aria-hidden="true" />
                  </div>
                  <div>
                    <div className="text-lg font-bold text-slate-900">Pharmacist: Apollo</div>
                    <div className="text-base text-slate-700">Medicine stock and health alerts</div>
                  </div>
                </div>
                <span className="text-base text-blue-800 font-semibold whitespace-nowrap">
                  {demoLoading === 'pharmacist' ? 'Signing in...' : 'Open'}
                </span>
              </button>
            </div>

            <p className="mt-6 p-4 rounded-xl bg-slate-100 border border-slate-200 text-base text-slate-700">
              Your sign-in is kept safe on this device.
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}
