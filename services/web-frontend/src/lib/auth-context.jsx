'use client';

import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { BACKEND_BASE_URL } from '@/lib/runtime-config';

const STORAGE_KEY = 'telehealth_auth';
const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    try {
      const raw = typeof window !== 'undefined' ? window.localStorage.getItem(STORAGE_KEY) : null;
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.token && parsed?.user) {
          setToken(parsed.token);
          setUser(parsed.user);
          window.localStorage.setItem('token', parsed.token);
        }
      }
    } catch {
      if (typeof window !== 'undefined') {
        window.localStorage.removeItem(STORAGE_KEY);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  const persistSession = useCallback((nextToken, nextUser) => {
    setToken(nextToken);
    setUser(nextUser);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ token: nextToken, user: nextUser }));
      window.localStorage.setItem('token', nextToken);
    }
  }, []);

  const logout = useCallback(() => {
    setToken(null);
    setUser(null);
    if (typeof window !== 'undefined') {
      window.localStorage.removeItem(STORAGE_KEY);
      window.localStorage.removeItem('token');
    }
  }, []);

  const login = useCallback(async (email, password, role) => {
    const res = await fetch(`${BACKEND_BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        password,
        ...(role ? { role } : {}),
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error || data?.message || 'Sign in failed');
    }
    if (data.token && data.user) {
      persistSession(data.token, data.user);
    }
    return data;
  }, [persistSession]);

  const demoLogin = useCallback(async (role) => {
    const res = await fetch(`${BACKEND_BASE_URL}/api/auth/demo-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error || data?.message || 'Demo sign in failed');
    }
    if (data.token && data.user) {
      persistSession(data.token, data.user);
    }
    return data;
  }, [persistSession]);

  const signup = useCallback(async (payload) => {
    const res = await fetch(`${BACKEND_BASE_URL}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data?.error || data?.message || 'Registration failed');
    }
    if (data.token && data.user) {
      persistSession(data.token, data.user);
    }
    return data;
  }, [persistSession]);

  const authFetch = useCallback((url, opts = {}) => {
    const resolvedUrl = url.startsWith('/') ? `${BACKEND_BASE_URL}${url}` : url;
    const activeToken =
      token || (typeof window !== 'undefined' ? window.localStorage.getItem('token') : null);
    const headers = new Headers(opts.headers || {});
    if (activeToken && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${activeToken}`);
    }
    return fetch(resolvedUrl, { ...opts, headers });
  }, [token]);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        loading,
        login,
        demoLogin,
        signup,
        logout,
        authFetch,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
