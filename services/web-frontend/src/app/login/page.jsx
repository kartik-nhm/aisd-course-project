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
      setError(err.message || 'Invalid credentials');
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
      setError(err.message || 'Demo login failed');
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
      if (!res.ok) throw new Error(data?.error || 'Failed to send OTP');
      setOtpSent(true);
      setOtpStatus({
        type: 'success',
        message: 'Verification code dispatched. Check your inbox (or API logs in local mode).',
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
      setOtpStatus({ type: 'error', message: 'Email and 6-digit OTP code are required.' });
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
        message: 'Email OTP verified successfully! You may now sign in with your password.',
      });
      setEmail(otpEmail.trim());
    } catch (err) {
      setOtpStatus({ type: 'error', message: err.message });
    } finally {
      setOtpLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <Header />

      <main className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="max-w-4xl w-full grid grid-cols-1 lg:grid-cols-5 gap-6">
          {/* Left: Auth Card */}
          <div className="lg:col-span-3 bg-slate-900 border border-slate-800 rounded-3xl p-6 sm:p-8 shadow-2xl">
            <div className="flex items-center justify-between mb-6">
              <div>
                <h1 className="text-2xl font-bold text-white tracking-tight">Sign In</h1>
                <p className="text-xs text-slate-400 mt-1">
                  Access patient EHR, doctor clinical AI scribe, or pharmacy inventory.
                </p>
              </div>
              <div className="w-10 h-10 rounded-xl bg-blue-600/20 border border-blue-500/30 text-blue-400 flex items-center justify-center">
                <LogIn className="w-5 h-5" />
              </div>
            </div>

            {/* Tab Switcher */}
            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-950 border border-slate-800 mb-6">
              <button
                type="button"
                onClick={() => setActiveTab('password')}
                className={`py-2 rounded-lg text-xs font-semibold transition ${
                  activeTab === 'password'
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Password Sign In
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('otp')}
                className={`py-2 rounded-lg text-xs font-semibold transition ${
                  activeTab === 'otp'
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Email OTP Verification
              </button>
            </div>

            {error && (
              <div className="mb-4 p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
                <span>{error}</span>
              </div>
            )}

            {activeTab === 'password' ? (
              <form onSubmit={handlePasswordLogin} className="space-y-4">
                <div>
                  <label htmlFor="login-email" className="block text-xs font-medium text-slate-300 mb-1.5">
                    Email Address
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="login-email"
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@telehealth.org"
                      required
                      className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="login-password" className="block text-xs font-medium text-slate-300 mb-1.5">
                    Password
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="login-password"
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="••••••••"
                      required
                      className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="login-role" className="block text-xs font-medium text-slate-300 mb-1.5">
                    Account Role <span className="text-slate-500">(optional)</span>
                  </label>
                  <select
                    id="login-role"
                    value={role}
                    onChange={(e) => setRole(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm text-white focus:outline-none focus:border-blue-500"
                  >
                    <option value="">Auto-detect Role</option>
                    <option value="01">01 — Patient</option>
                    <option value="02">02 — Doctor</option>
                    <option value="03">03 — Pharmacist</option>
                  </select>
                </div>

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold shadow-lg shadow-blue-600/20 flex items-center justify-center gap-2 transition disabled:opacity-50"
                >
                  <span>{submitting ? 'Signing in...' : 'Sign In to Portal'}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </form>
            ) : (
              <div className="space-y-4">
                {otpStatus.message && (
                  <div
                    className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
                      otpStatus.type === 'success'
                        ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                        : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
                    }`}
                  >
                    {otpStatus.type === 'success' ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-400" />
                    ) : (
                      <AlertCircle className="w-4 h-4 shrink-0 text-rose-400" />
                    )}
                    <span>{otpStatus.message}</span>
                  </div>
                )}

                <form onSubmit={handleSendOtp} className="space-y-3">
                  <label htmlFor="otp-email" className="block text-xs font-medium text-slate-300">
                    Registered Email
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="otp-email"
                      type="email"
                      value={otpEmail}
                      onChange={(e) => setOtpEmail(e.target.value)}
                      placeholder="kartik@telehealth.org"
                      required
                      className="flex-1 px-3.5 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                    />
                    <button
                      type="submit"
                      disabled={otpLoading}
                      className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold transition disabled:opacity-50 whitespace-nowrap"
                    >
                      {otpLoading ? 'Sending...' : otpSent ? 'Resend OTP' : 'Send OTP'}
                    </button>
                  </div>
                </form>

                <form onSubmit={handleVerifyOtp} className="space-y-3 pt-2 border-t border-slate-800">
                  <label htmlFor="otp-code" className="block text-xs font-medium text-slate-300">
                    6-Digit Verification Code
                  </label>
                  <div className="flex gap-2">
                    <div className="relative flex-1">
                      <KeyRound className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                      <input
                        id="otp-code"
                        type="text"
                        value={otpCode}
                        onChange={(e) => setOtpCode(e.target.value)}
                        placeholder="123456"
                        maxLength={6}
                        className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-950 border border-slate-800 text-sm font-mono text-white placeholder-slate-500 focus:outline-none focus:border-blue-500"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={otpLoading}
                      className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition disabled:opacity-50 whitespace-nowrap"
                    >
                      Verify OTP
                    </button>
                  </div>
                </form>
              </div>
            )}

            <div className="mt-6 pt-5 border-t border-slate-800 flex items-center justify-between text-xs text-slate-400">
              <span>New to Smart Telehealth?</span>
              <Link href="/signup" className="text-blue-400 hover:text-blue-300 font-semibold">
                Create an Account &rarr;
              </Link>
            </div>
          </div>

          {/* Right: 1-Click Demo Personas */}
          <div className="lg:col-span-2 bg-slate-900/70 border border-slate-800 rounded-3xl p-6 flex flex-col justify-between">
            <div>
              <div className="flex items-center gap-2 text-xs font-semibold text-emerald-400 uppercase tracking-wider mb-2">
                <ShieldCheck className="w-4 h-4" />
                <span>Instant Sandbox Access</span>
              </div>
              <h2 className="text-lg font-bold text-white">1-Click Demo Personas</h2>
              <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                Sign in immediately with pre-seeded clinical roles to evaluate workflows without manual registration.
              </p>

              <div className="mt-5 space-y-3">
                <button
                  type="button"
                  disabled={Boolean(demoLoading)}
                  onClick={() => handleDemoLogin('patient')}
                  className="w-full p-3.5 rounded-2xl bg-slate-950 hover:bg-slate-800/80 border border-slate-800 hover:border-blue-500/40 text-left flex items-center justify-between transition group disabled:opacity-50"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-xl bg-blue-500/15 text-blue-400 flex items-center justify-center">
                      <User className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-xs font-bold text-white">Patient: Kartik</div>
                      <div className="text-[11px] text-slate-400">Records, Labs & AI Chat</div>
                    </div>
                  </div>
                  <span className="text-xs text-blue-400 font-semibold">
                    {demoLoading === 'patient' ? 'Signing in...' : 'Enter →'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={Boolean(demoLoading)}
                  onClick={() => handleDemoLogin('doctor')}
                  className="w-full p-3.5 rounded-2xl bg-slate-950 hover:bg-slate-800/80 border border-slate-800 hover:border-emerald-500/40 text-left flex items-center justify-between transition group disabled:opacity-50"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-xl bg-emerald-500/15 text-emerald-400 flex items-center justify-center">
                      <Stethoscope className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-xs font-bold text-white">Doctor: Dr. Priya</div>
                      <div className="text-[11px] text-slate-400">Queue, AI Scribe & Rx</div>
                    </div>
                  </div>
                  <span className="text-xs text-emerald-400 font-semibold">
                    {demoLoading === 'doctor' ? 'Signing in...' : 'Enter →'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={Boolean(demoLoading)}
                  onClick={() => handleDemoLogin('pharmacist')}
                  className="w-full p-3.5 rounded-2xl bg-slate-950 hover:bg-slate-800/80 border border-slate-800 hover:border-amber-500/40 text-left flex items-center justify-between transition group disabled:opacity-50"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-xl bg-amber-500/15 text-amber-400 flex items-center justify-center">
                      <Building2 className="w-4 h-4" />
                    </div>
                    <div>
                      <div className="text-xs font-bold text-white">Pharmacist: Apollo</div>
                      <div className="text-[11px] text-slate-400">Shelf Inventory & Surge Alerts</div>
                    </div>
                  </div>
                  <span className="text-xs text-amber-400 font-semibold">
                    {demoLoading === 'pharmacist' ? 'Signing in...' : 'Enter →'}
                  </span>
                </button>
              </div>
            </div>

            <div className="mt-6 p-3 rounded-xl bg-slate-950/80 border border-slate-800 text-[11px] text-slate-400 leading-relaxed">
              JWT session tokens are stored securely in browser storage and attached automatically to protected endpoints.
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
