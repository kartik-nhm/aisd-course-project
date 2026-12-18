'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import Header from '@/components/Header';
import { useAuth } from '@/lib/auth-context';
import {
  UserPlus,
  Mail,
  Lock,
  Phone,
  User,
  MapPin,
  AlertCircle,
  ArrowRight,
} from 'lucide-react';

export default function SignupPage() {
  const router = useRouter();
  const { signup } = useAuth();

  const [form, setForm] = useState({
    name: '',
    email: '',
    phone: '',
    password: '',
    pincode: '',
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const updateField = (key, val) => {
    setForm((prev) => ({ ...prev, [key]: val }));
  };

  const validate = () => {
    if (!form.name.trim() || form.name.trim().length < 2) {
      return 'Full name must be at least 2 characters.';
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
      return 'Please enter a valid email address.';
    }
    if (!/^[6-9]\d{9}$/.test(form.phone.replace(/[\s-]/g, '').replace(/^(\+91|0)/, ''))) {
      return 'Enter a valid 10-digit Indian mobile number starting with 6-9.';
    }
    if (form.password.length < 8 || form.password.length > 128) {
      return 'Password must be 8 to 128 characters.';
    }
    if (form.pincode.trim() && !/^\d{6}$/.test(form.pincode.trim())) {
      return 'Pincode must be a 6 digit postal code.';
    }
    return '';
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    const validationError = validate();
    if (validationError) {
      setError(validationError);
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        name: form.name.trim(),
        email: form.email.trim(),
        phone: form.phone.trim(),
        password: form.password,
        role: '01',
        ...(form.pincode.trim() ? { pincode: form.pincode.trim() } : {}),
      };
      await signup(payload);
      router.push('/patient/records');
    } catch (err) {
      setError(err.message || 'Unable to register account');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <Header />

      <main className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="max-w-lg w-full bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 shadow-sm">
          <div className="flex items-center justify-between mb-6">
            <div>
              <h1 className="text-3xl font-bold text-slate-900">Create your account</h1>
              <p className="text-base text-slate-700 mt-2">
                This is for patients. Doctor and pharmacist accounts are set up by an administrator.
              </p>
            </div>
            <div className="w-12 h-12 shrink-0 rounded-xl bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center">
              <UserPlus className="w-6 h-6" aria-hidden="true" />
            </div>
          </div>

          {error && (
            <div role="alert" className="mb-4 p-4 rounded-xl bg-red-50 border border-red-300 text-red-900 text-base font-medium flex items-center gap-3">
              <AlertCircle className="w-6 h-6 shrink-0 text-red-700" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-5">
            <div>
              <label htmlFor="signup-name" className="block text-lg font-semibold text-slate-900 mb-2">Full name</label>
              <div className="relative">
                <User className="w-5 h-5 text-slate-600 absolute left-4 top-1/2 -translate-y-1/2" />
                <input
                  id="signup-name"
                  type="text"
                  value={form.name}
                  onChange={(e) => updateField('name', e.target.value)}
                  placeholder="Aarav Sharma"
                  required
                  className="w-full pl-12 pr-4 min-h-12 py-2 rounded-xl bg-white border-2 border-slate-300 text-lg text-slate-900 placeholder-slate-600 focus:outline-none focus:border-blue-700"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <div>
                <label htmlFor="signup-email" className="block text-lg font-semibold text-slate-900 mb-2">Email</label>
                <div className="relative">
                  <Mail className="w-5 h-5 text-slate-600 absolute left-4 top-1/2 -translate-y-1/2" />
                  <input
                    id="signup-email"
                    type="email"
                    value={form.email}
                    onChange={(e) => updateField('email', e.target.value)}
                    placeholder="name@example.org"
                    required
                    className="w-full pl-12 pr-4 min-h-12 py-2 rounded-xl bg-white border-2 border-slate-300 text-lg text-slate-900 placeholder-slate-600 focus:outline-none focus:border-blue-700"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="signup-phone" className="block text-lg font-semibold text-slate-900 mb-2">Mobile number</label>
                <div className="relative">
                  <Phone className="w-5 h-5 text-slate-600 absolute left-4 top-1/2 -translate-y-1/2" />
                  <input
                    id="signup-phone"
                    type="tel"
                    value={form.phone}
                    onChange={(e) => updateField('phone', e.target.value)}
                    placeholder="10-digit mobile number"
                    required
                    className="w-full pl-12 pr-4 min-h-12 py-2 rounded-xl bg-white border-2 border-slate-300 text-lg text-slate-900 placeholder-slate-600 focus:outline-none focus:border-blue-700"
                  />
                </div>
              </div>
            </div>

            <div>
              <label htmlFor="signup-password" className="block text-lg font-semibold text-slate-900 mb-2">Password</label>
              <div className="relative">
                <Lock className="w-5 h-5 text-slate-600 absolute left-4 top-1/2 -translate-y-1/2" />
                <input
                  id="signup-password"
                  type="password"
                  minLength={8}
                  maxLength={128}
                  value={form.password}
                  onChange={(e) => updateField('password', e.target.value)}
                  placeholder="8 to 128 characters"
                  required
                  className="w-full pl-12 pr-4 min-h-12 py-2 rounded-xl bg-white border-2 border-slate-300 text-lg text-slate-900 placeholder-slate-600 focus:outline-none focus:border-blue-700"
                />
              </div>
            </div>

            <div>
              <label htmlFor="signup-pincode" className="block text-lg font-semibold text-slate-900 mb-2">
                Area pincode <span className="text-slate-700 font-normal">(optional)</span>
              </label>
              <div className="relative">
                <MapPin className="w-5 h-5 text-slate-600 absolute left-4 top-1/2 -translate-y-1/2" />
                <input
                  id="signup-pincode"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={form.pincode}
                  onChange={(e) => updateField('pincode', e.target.value)}
                  placeholder="560001"
                  className="w-full pl-12 pr-4 min-h-12 py-2 rounded-xl bg-white border-2 border-slate-300 text-lg text-slate-900 placeholder-slate-600 focus:outline-none focus:border-blue-700"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full min-h-12 px-5 text-lg font-semibold rounded-xl bg-blue-700 hover:bg-blue-800 text-white flex items-center justify-center gap-2 disabled:opacity-60"
            >
              <span>{submitting ? 'Creating account...' : 'Create account'}</span>
              <ArrowRight className="w-5 h-5" aria-hidden="true" />
            </button>
          </form>

          <div className="mt-6 pt-5 border-t border-slate-200 flex flex-col gap-3 text-lg text-slate-700">
            <span>Already have an account?</span>
            <Link href="/login" className="min-h-12 px-5 text-lg font-semibold rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-blue-800 inline-flex items-center justify-center">
              Sign in instead
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
