'use client';

import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Activity,
  Video,
  Stethoscope,
  MessageSquare,
  FileText,
  Building2,
  Package,
  LogIn,
  LogOut,
  ChevronDown,
  UserCheck,
  Menu,
  X,
  Sparkles,
} from 'lucide-react';
import { BACKEND_BASE_URL } from '@/lib/runtime-config';
import { useAuth } from '@/lib/auth-context';
import { useCopilot } from '@/lib/copilot-context';

const DEMO_PERSONAS = [
  { role: 'patient', label: 'Patient: Kartik', badge: 'Patient' },
  { role: 'doctor', label: 'Doctor: Dr. Priya', badge: 'Doctor' },
  { role: 'pharmacist', label: 'Pharmacist: Apollo', badge: 'Pharmacist' },
];

export default function Header() {
  const pathname = usePathname();
  const { user, demoLogin, logout } = useAuth();
  const { isOpen: copilotOpen, toggleDrawer: toggleCopilot } = useCopilot();
  const [latencyMs, setLatencyMs] = useState(null);
  const [online, setOnline] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [demoMenuOpen, setDemoMenuOpen] = useState(false);
  const [switchingRole, setSwitchingRole] = useState(null);
  const demoMenuRef = useRef(null);

  useEffect(() => {
    let active = true;
    const pingStart = Date.now();
    fetch(`${BACKEND_BASE_URL}/health`)
      .then((res) => {
        if (!active) return;
        if (res.ok) {
          setLatencyMs(Math.max(1, Date.now() - pingStart));
          setOnline(true);
        } else {
          setOnline(false);
          setLatencyMs(null);
        }
      })
      .catch(() => {
        if (!active) return;
        setOnline(false);
        setLatencyMs(null);
      });
    return () => {
      active = false;
    };
  }, [pathname]);

  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (demoMenuRef.current && !demoMenuRef.current.contains(e.target)) {
        setDemoMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  const handleDemoSwitch = async (role) => {
    setSwitchingRole(role);
    try {
      await demoLogin(role);
      setDemoMenuOpen(false);
      setMobileMenuOpen(false);
    } catch (err) {
      console.error('Demo switch failed:', err);
    } finally {
      setSwitchingRole(null);
    }
  };

  const navItems = [
    { label: 'Overview', href: '/', icon: Activity, agentId: 'nav.link.overview' },
    { label: 'Consultation', href: '/patient/consultation', icon: Video, agentId: 'nav.link.consultation' },
    { label: 'Doctor Hub', href: '/doctor/queue', icon: Stethoscope, agentId: 'nav.link.doctor-hub' },
    { label: 'AI Chat', href: '/patient/chat', icon: MessageSquare, agentId: 'nav.link.ai-chat' },
    { label: 'Records & Rx', href: '/patient/records', icon: FileText, agentId: 'nav.link.records' },
    { label: 'Pharmacy Radar', href: '/pharmacy/alerts', icon: Building2, agentId: 'nav.link.pharmacy-alerts' },
    { label: 'Inventory', href: '/pharmacy/inventory', icon: Package, agentId: 'nav.link.inventory' },
  ];

  return (
    <header className="sticky top-0 z-50 bg-slate-950/90 backdrop-blur-md border-b border-slate-800/80">
      <div className="max-w-7xl w-full mx-auto px-4 sm:px-6">
        <div className="flex items-center justify-between h-16 gap-3">
          {/* Brand Identity */}
          <Link href="/" className="flex items-center gap-2.5 shrink-0 group">
            <div className="w-8 h-8 rounded-lg bg-blue-600 flex items-center justify-center text-white shadow-sm shadow-blue-600/30 group-hover:scale-105 transition-transform">
              <Stethoscope className="w-4 h-4" />
            </div>
            <div className="flex items-center gap-1.5">
              <span className="font-semibold text-sm sm:text-base text-white tracking-tight whitespace-nowrap">
                Smart Telehealth
              </span>
              <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                AI
              </span>
            </div>
          </Link>

          {/* Navigation Items */}
          <nav className="hidden xl:flex items-center gap-1 bg-slate-900/60 p-1 rounded-xl border border-slate-800/80">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = item.href === '/' ? pathname === '/' : pathname.startsWith(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  data-agent-id={item.agentId}
                  data-agent-action="navigate"
                  data-agent-risk="read"
                  data-agent-label={`Navigate to ${item.label}`}
                  className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                    isActive
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>

          {/* Right Status Indicator, Auth Pill & Mobile Toggle */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={toggleCopilot}
              data-agent-id="copilot.btn.toggle"
              data-agent-action="toggle-copilot"
              data-agent-risk="read"
              data-agent-label="Toggle AI Copilot Drawer"
              className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 transition whitespace-nowrap ${
                copilotOpen
                  ? 'bg-blue-600 border-blue-500 text-white shadow-sm shadow-blue-600/30'
                  : 'bg-slate-900 hover:bg-slate-800 border-blue-500/35 text-blue-300 hover:text-white'
              }`}
              title="Open AI Copilot"
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">AI Copilot</span>
            </button>

            <div className="hidden sm:flex items-center gap-2 px-2.5 py-1 rounded-lg bg-slate-900/80 border border-slate-800 text-[11px] text-slate-300 whitespace-nowrap">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  online ? 'bg-emerald-400 animate-pulse' : 'bg-rose-400'
                }`}
              />
              <span>{online ? 'API Gateway Online' : 'Gateway Offline'}</span>
              {online && latencyMs !== null && (
                <span className="text-slate-500 font-mono text-[10px]">{latencyMs}ms</span>
              )}
            </div>

            {user ? (
              <div className="hidden md:flex items-center gap-1.5">
                <div className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-xs">
                  <UserCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                  <span className="text-slate-200 font-medium max-w-[110px] truncate">
                    {user.name}
                  </span>
                  <span className="text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-300 border border-blue-500/25">
                    {user.role}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={logout}
                  data-agent-id="auth.btn.logout"
                  data-agent-action="logout"
                  data-agent-risk="write"
                  data-agent-label="Sign Out"
                  className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-white text-xs font-medium inline-flex items-center gap-1 transition"
                  title="Sign Out"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign Out</span>
                </button>
              </div>
            ) : (
              <div className="hidden md:flex items-center gap-1.5 relative" ref={demoMenuRef}>
                <button
                  type="button"
                  onClick={() => setDemoMenuOpen((prev) => !prev)}
                  data-agent-id="auth.btn.demo-menu"
                  data-agent-action="open-demo-menu"
                  data-agent-risk="read"
                  data-agent-label="Open Demo Persona Menu"
                  className="px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-white text-xs font-medium inline-flex items-center gap-1 transition whitespace-nowrap"
                >
                  <span>Demo Persona</span>
                  <ChevronDown className="w-3.5 h-3.5" />
                </button>
                {demoMenuOpen && (
                  <div className="absolute right-0 top-10 w-52 bg-slate-900 border border-slate-700 rounded-xl shadow-2xl p-1.5 z-50">
                    <div className="px-2.5 py-1 text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                      1-Click Demo Login
                    </div>
                    {DEMO_PERSONAS.map((persona) => (
                      <button
                        key={persona.role}
                        type="button"
                        disabled={Boolean(switchingRole)}
                        onClick={() => handleDemoSwitch(persona.role)}
                        data-agent-id="auth.demo-switch"
                        data-agent-entity-id={persona.role}
                        data-agent-action="demo-login"
                        data-agent-risk="write"
                        data-agent-label={`Demo Sign In ${persona.badge}`}
                        className="w-full text-left px-2.5 py-2 rounded-lg text-xs text-slate-200 hover:bg-slate-800 flex items-center justify-between transition disabled:opacity-50"
                      >
                        <span>{switchingRole === persona.role ? 'Signing in...' : persona.label}</span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-300">
                          {persona.badge}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
                <Link
                  href="/login"
                  data-agent-id="nav.link.login"
                  data-agent-action="navigate"
                  data-agent-risk="read"
                  data-agent-label="Navigate to Sign In"
                  className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition whitespace-nowrap"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>Sign In</span>
                </Link>
              </div>
            )}

            {/* Mobile / Tablet Menu Button */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              className="xl:hidden p-2 rounded-lg bg-slate-900 border border-slate-800 text-slate-400 hover:text-white transition"
              aria-label="Toggle Navigation"
            >
              {mobileMenuOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* Mobile / Tablet Dropdown Menu */}
        {mobileMenuOpen && (
          <div className="xl:hidden py-3 border-t border-slate-800/80 space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = item.href === '/' ? pathname === '/' : pathname.startsWith(item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setMobileMenuOpen(false)}
                  data-agent-id={item.agentId}
                  data-agent-action="navigate"
                  data-agent-risk="read"
                  data-agent-label={`Navigate to ${item.label}`}
                  className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors ${
                    isActive
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-300 hover:bg-slate-900 hover:text-white'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </Link>
              );
            })}

            <div className="pt-2 mt-2 border-t border-slate-800/80 space-y-2 px-1">
              {user ? (
                <div className="flex items-center justify-between px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-800">
                  <div className="text-xs">
                    <span className="text-white font-semibold">{user.name}</span>
                    <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-300">
                      {user.role}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      logout();
                      setMobileMenuOpen(false);
                    }}
                    className="text-xs text-rose-400 hover:text-rose-300 font-medium inline-flex items-center gap-1"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Sign Out
                  </button>
                </div>
              ) : (
                <>
                  <Link
                    href="/login"
                    onClick={() => setMobileMenuOpen(false)}
                    className="w-full px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
                  >
                    <LogIn className="w-3.5 h-3.5" />
                    Sign In / Register
                  </Link>
                  <div className="grid grid-cols-3 gap-1.5">
                    {DEMO_PERSONAS.map((persona) => (
                      <button
                        key={persona.role}
                        type="button"
                        onClick={() => handleDemoSwitch(persona.role)}
                        data-agent-id="auth.demo-switch"
                        data-agent-entity-id={persona.role}
                        data-agent-action="demo-login"
                        data-agent-risk="write"
                        data-agent-label={`Demo Sign In ${persona.badge}`}
                        className="px-2 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-[11px] text-slate-300 hover:text-white"
                      >
                        Demo {persona.badge}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </header>
  );
}
