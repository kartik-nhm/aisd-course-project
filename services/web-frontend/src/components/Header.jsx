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
  MapPin,
  HeartPulse,
} from 'lucide-react';
import { BACKEND_BASE_URL } from '@/lib/runtime-config';
import { useAuth } from '@/lib/auth-context';
import { useCopilot } from '@/lib/copilot-context';

const DEMO_PERSONAS = [
  { role: 'patient', label: 'Patient: Kartik', badge: 'Patient' },
  { role: 'doctor', label: 'Doctor: Dr. Priya', badge: 'Doctor' },
  { role: 'pharmacist', label: 'Pharmacist: Apollo', badge: 'Pharmacist' },
];

const NAV_GROUPS = [
  {
    id: 'patient',
    label: 'Patient Care',
    icon: HeartPulse,
    matchPrefix: '/patient',
    agentId: 'nav.group.patient',
    items: [
      {
        label: 'Consultation',
        description: 'Live Jitsi room & intake',
        href: '/patient/consultation',
        icon: Video,
        agentId: 'nav.link.consultation',
      },
      {
        label: 'AI Chat',
        description: 'Multilingual symptom triage',
        href: '/patient/chat',
        icon: MessageSquare,
        agentId: 'nav.link.ai-chat',
      },
      {
        label: 'Records & Rx',
        description: 'EHR history & signed PDFs',
        href: '/patient/records',
        icon: FileText,
        agentId: 'nav.link.records',
      },
      {
        label: 'Find Pharmacy',
        description: 'Nearby stores & stock',
        href: '/patient/pharmacies',
        icon: MapPin,
        agentId: 'nav.link.find-pharmacy',
      },
      {
        label: 'Follow-ups',
        description: 'Check-ins after your visit',
        href: '/patient/followups',
        icon: HeartPulse,
        agentId: 'nav.link.followups',
      },
    ],
  },
  {
    id: 'doctor',
    label: 'Doctor',
    icon: Stethoscope,
    matchPrefix: '/doctor',
    agentId: 'nav.group.doctor',
    items: [
      {
        label: 'Doctor Hub',
        description: 'Live queue, AI scribe & Rx',
        href: '/doctor/queue',
        icon: Stethoscope,
        agentId: 'nav.link.doctor-hub',
      },
      {
        label: 'My Patients',
        description: 'Longitudinal patient directory',
        href: '/doctor/patients',
        icon: UserCheck,
        agentId: 'nav.link.doctor-patients',
      },
      {
        label: 'Follow-ups',
        description: 'Patients who need a call',
        href: '/doctor/followups',
        icon: HeartPulse,
        agentId: 'nav.link.doctor-followups',
      },
    ],
  },
  {
    id: 'pharmacy',
    label: 'Pharmacy',
    icon: Building2,
    matchPrefix: '/pharmacy',
    agentId: 'nav.group.pharmacy',
    items: [
      {
        label: 'Pharmacy Radar',
        description: 'Regional surge alerts',
        href: '/pharmacy/alerts',
        icon: Building2,
        agentId: 'nav.link.pharmacy-alerts',
      },
      {
        label: 'Inventory',
        description: 'Shelf stock & deficit check',
        href: '/pharmacy/inventory',
        icon: Package,
        agentId: 'nav.link.inventory',
      },
    ],
  },
];

export default function Header() {
  const pathname = usePathname();
  const { user, demoLogin, logout } = useAuth();
  const { isOpen: copilotOpen, toggleDrawer: toggleCopilot } = useCopilot();
  const [latencyMs, setLatencyMs] = useState(null);
  const [online, setOnline] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [demoMenuOpen, setDemoMenuOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [openNavGroup, setOpenNavGroup] = useState(null);
  const [switchingRole, setSwitchingRole] = useState(null);
  const demoMenuRef = useRef(null);
  const profileMenuRef = useRef(null);
  const navMenuRef = useRef(null);

  useEffect(() => {
    setOpenNavGroup(null);
    setDemoMenuOpen(false);
    setProfileMenuOpen(false);
    setMobileMenuOpen(false);
  }, [pathname]);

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
      if (profileMenuRef.current && !profileMenuRef.current.contains(e.target)) {
        setProfileMenuOpen(false);
      }
      if (navMenuRef.current && !navMenuRef.current.contains(e.target)) {
        setOpenNavGroup(null);
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setOpenNavGroup(null);
        setDemoMenuOpen(false);
        setProfileMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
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

  const isOverviewActive = pathname === '/';

  return (
    <header className="sticky top-0 z-50 w-full bg-slate-950/95 backdrop-blur-md border-b border-slate-800">
      <div className="max-w-7xl w-full mx-auto px-4 sm:px-6">
        <div className="flex items-center justify-between h-[72px] gap-4">
          {/* Left: Brand + Grouped Desktop Navigation */}
          <div className="flex items-center gap-4 xl:gap-5 shrink-0">
            <Link href="/" className="flex items-center gap-3 shrink-0" aria-label="Smart Telehealth home">
              <svg viewBox="0 0 32 32" className="w-9 h-9 shrink-0" aria-hidden="true">
                <rect width="32" height="32" rx="8" className="fill-blue-600" />
                <path d="M13 7h6v6h6v6h-6v6h-6v-6H7v-6h6z" fill="#fff" />
              </svg>
              <span className="font-display font-semibold text-lg text-white tracking-tight whitespace-nowrap">
                Smart Telehealth
              </span>
            </Link>

            <nav ref={navMenuRef} className="hidden xl:flex items-center gap-1.5 shrink-0" aria-label="Primary">
              <Link
                href="/"
                data-agent-id="nav.link.overview"
                data-agent-action="navigate"
                data-agent-risk="read"
                data-agent-label="Navigate to Overview"
                className={`flex items-center gap-2 px-2.5 xl:px-3.5 py-2 rounded-xl text-[13px] xl:text-sm font-medium whitespace-nowrap transition-colors ${
                  isOverviewActive
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-300 hover:text-white hover:bg-slate-900'
                }`}
              >
                <Activity className="w-4 h-4 shrink-0" />
                <span>Overview</span>
              </Link>

              {NAV_GROUPS.map((group) => {
                const GroupIcon = group.icon;
                const isGroupActive = pathname.startsWith(group.matchPrefix);
                const isOpen = openNavGroup === group.id;

                return (
                  <div key={group.id} className="relative">
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      aria-haspopup="menu"
                      onClick={() => {
                        setDemoMenuOpen(false);
                        setProfileMenuOpen(false);
                        setOpenNavGroup((prev) => (prev === group.id ? null : group.id));
                      }}
                      data-agent-id={group.agentId}
                      data-agent-action="toggle-nav-group"
                      data-agent-risk="read"
                      data-agent-label={`Toggle ${group.label} Menu`}
                      className={`flex items-center gap-2 px-2.5 xl:px-3.5 py-2 rounded-xl text-[13px] xl:text-sm font-medium whitespace-nowrap transition-colors ${
                        isGroupActive || isOpen
                          ? 'bg-slate-800 text-white'
                          : 'text-slate-300 hover:text-white hover:bg-slate-900'
                      }`}
                    >
                      <GroupIcon className="w-4 h-4 shrink-0" />
                      <span>{group.label}</span>
                      {isGroupActive && (
                        <span className="w-2 h-2 rounded-full bg-blue-400 shrink-0" aria-hidden="true" />
                      )}
                      <ChevronDown
                        className={`w-4 h-4 shrink-0 transition-transform duration-150 ${
                          isOpen ? 'rotate-180 text-white' : 'text-slate-500'
                        }`}
                      />
                    </button>

                    {isOpen && (
                      <div
                        role="menu"
                        className="absolute left-0 top-12 w-72 bg-slate-900 border border-slate-700 rounded-xl shadow-2xl p-2 z-50"
                      >
                        <div className="px-3 py-1.5 text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
                          {group.label}
                        </div>
                        {group.items.map((item) => {
                          const ItemIcon = item.icon;
                          const isItemActive = pathname.startsWith(item.href);
                          return (
                            <Link
                              key={item.href}
                              href={item.href}
                              role="menuitem"
                              onClick={() => setOpenNavGroup(null)}
                              data-agent-id={item.agentId}
                              data-agent-action="navigate"
                              data-agent-risk="read"
                              data-agent-label={`Navigate to ${item.label}`}
                              className={`flex items-start gap-3 px-3 py-2.5 rounded-lg transition-colors ${
                                isItemActive
                                  ? 'bg-blue-600/15 text-white border border-blue-500/30'
                                  : 'text-slate-200 hover:bg-slate-800 hover:text-white border border-transparent'
                              }`}
                            >
                              <ItemIcon
                                className={`w-4 h-4 mt-0.5 shrink-0 ${
                                  isItemActive ? 'text-blue-400' : 'text-slate-400'
                                }`}
                              />
                              <div className="min-w-0">
                                <div className="text-sm font-semibold leading-tight">{item.label}</div>
                                <div className="text-xs text-slate-400 leading-snug mt-0.5">
                                  {item.description}
                                </div>
                              </div>
                            </Link>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </nav>
          </div>

          {/* Right: Copilot, Tiny API Indicator, Profile Dropdown, Mobile Toggle */}
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={toggleCopilot}
              data-agent-id="copilot.btn.toggle"
              data-agent-action="toggle-copilot"
              data-agent-risk="read"
              data-agent-label="Toggle AI Copilot Drawer"
              className={`px-3 xl:px-3.5 py-2 rounded-xl border text-[13px] xl:text-sm font-semibold inline-flex items-center gap-2 transition whitespace-nowrap ${
                copilotOpen
                  ? 'bg-blue-600 border-blue-500 text-white shadow-sm shadow-blue-600/30'
                  : 'bg-slate-900 hover:bg-slate-800 border-blue-500/35 text-blue-300 hover:text-white'
              }`}
              title="Open AI Copilot"
            >
              <Sparkles className="w-4 h-4 shrink-0" />
              <span className="hidden sm:inline">AI Copilot</span>
            </button>

            {/* Tiny Backend API Connection Pill */}
            <div
              className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-900/90 border border-slate-800 text-xs text-slate-300 whitespace-nowrap"
              title={online ? `Backend API Connected (${latencyMs ?? '—'}ms)` : 'Backend API Offline'}
              aria-label={online ? `Backend API Connected ${latencyMs ?? ''}ms` : 'Backend API Offline'}
            >
              <span
                className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                  online ? 'bg-emerald-400 animate-pulse' : 'bg-rose-400'
                }`}
              />
              <span className="font-mono text-[11px] text-slate-300">
                {online ? (latencyMs !== null ? `${latencyMs}ms` : 'API') : 'Offline'}
              </span>
            </div>

            {user ? (
              <div className="hidden md:block relative shrink-0" ref={profileMenuRef}>
                <button
                  type="button"
                  aria-expanded={profileMenuOpen}
                  aria-haspopup="menu"
                  onClick={() => {
                    setOpenNavGroup(null);
                    setProfileMenuOpen((prev) => !prev);
                  }}
                  data-agent-id="auth.btn.profile-menu"
                  data-agent-action="open-profile-menu"
                  data-agent-risk="read"
                  data-agent-label="Open Profile Menu"
                  className="flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-[13px] xl:text-sm transition whitespace-nowrap"
                >
                  <UserCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span className="text-slate-100 font-medium max-w-[145px] truncate">
                    {user.name}
                  </span>
                  <ChevronDown
                    className={`w-4 h-4 text-slate-400 transition-transform duration-150 ${
                      profileMenuOpen ? 'rotate-180 text-white' : ''
                    }`}
                  />
                </button>

                {profileMenuOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 top-12 w-60 bg-slate-900 border border-slate-700 rounded-xl shadow-2xl p-2 z-50"
                  >
                    <div className="px-3 py-2 border-b border-slate-800 mb-1.5">
                      <div className="text-sm font-semibold text-white truncate">{user.name}</div>
                      {(user.email || user.phone) && (
                        <div className="text-xs text-slate-400 truncate mt-0.5">
                          {user.email || user.phone}
                        </div>
                      )}
                      <div className="mt-2 inline-flex items-center px-2 py-0.5 rounded bg-blue-500/15 text-blue-300 border border-blue-500/25 text-[11px] font-semibold uppercase">
                        {user.role}
                      </div>
                    </div>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setProfileMenuOpen(false);
                        logout();
                      }}
                      data-agent-id="auth.btn.logout"
                      data-agent-action="logout"
                      data-agent-risk="write"
                      data-agent-label="Sign Out"
                      className="w-full text-left px-3 py-2 rounded-lg text-sm font-medium text-rose-300 hover:text-rose-200 hover:bg-rose-500/10 flex items-center gap-2.5 transition"
                    >
                      <LogOut className="w-4 h-4 shrink-0" />
                      <span>Sign Out</span>
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="hidden md:flex items-center gap-2 relative shrink-0" ref={demoMenuRef}>
                <button
                  type="button"
                  onClick={() => {
                    setOpenNavGroup(null);
                    setDemoMenuOpen((prev) => !prev);
                  }}
                  data-agent-id="auth.btn.demo-menu"
                  data-agent-action="open-demo-menu"
                  data-agent-risk="read"
                  data-agent-label="Open Demo Persona Menu"
                  className="px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-200 hover:text-white text-[13px] xl:text-sm font-medium inline-flex items-center gap-1.5 transition whitespace-nowrap"
                >
                  <span>Demo Persona</span>
                  <ChevronDown className="w-4 h-4" />
                </button>
                {demoMenuOpen && (
                  <div className="absolute right-0 top-12 w-56 bg-slate-900 border border-slate-700 rounded-xl shadow-2xl p-2 z-50">
                    <div className="px-3 py-1 text-[11px] uppercase tracking-wider text-slate-400 font-semibold">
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
                        className="w-full text-left px-3 py-2 rounded-lg text-sm text-slate-200 hover:bg-slate-800 flex items-center justify-between transition disabled:opacity-50"
                      >
                        <span>{switchingRole === persona.role ? 'Signing in...' : persona.label}</span>
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-300">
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
                  className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-[13px] xl:text-sm font-semibold inline-flex items-center gap-2 transition whitespace-nowrap"
                >
                  <LogIn className="w-4 h-4" />
                  <span>Sign In</span>
                </Link>
              </div>
            )}

            {/* Mobile / Tablet Menu Button */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              className="xl:hidden p-2.5 rounded-xl bg-slate-900 border border-slate-800 text-slate-300 hover:text-white transition"
              aria-label="Toggle Navigation"
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>

        {/* Mobile / Tablet Grouped Navigation Menu */}
        {mobileMenuOpen && (
          <div className="xl:hidden py-3 border-t border-slate-800/80 space-y-3">
            <Link
              href="/"
              onClick={() => setMobileMenuOpen(false)}
              data-agent-id="nav.link.overview"
              data-agent-action="navigate"
              data-agent-risk="read"
              data-agent-label="Navigate to Overview"
              className={`flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                isOverviewActive
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-300 hover:bg-slate-900 hover:text-white'
              }`}
            >
              <Activity className="w-4 h-4 shrink-0" />
              <span>Overview</span>
            </Link>

            {NAV_GROUPS.map((group) => (
              <div key={group.id} className="space-y-1">
                <div className="px-3 text-[11px] uppercase tracking-wider font-semibold text-slate-500">
                  {group.label}
                </div>
                {group.items.map((item) => {
                  const Icon = item.icon;
                  const isActive = pathname.startsWith(item.href);
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={() => setMobileMenuOpen(false)}
                      data-agent-id={item.agentId}
                      data-agent-action="navigate"
                      data-agent-risk="read"
                      data-agent-label={`Navigate to ${item.label}`}
                      className={`flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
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
              </div>
            ))}

            <div className="pt-2 mt-2 border-t border-slate-800/80 space-y-2 px-1">
              {user ? (
                <div className="flex items-center justify-between px-3 py-2 rounded-lg bg-slate-900 border border-slate-800">
                  <div className="text-sm">
                    <span className="text-white font-semibold">{user.name}</span>
                    <span className="ml-2 text-xs px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-300">
                      {user.role}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      logout();
                      setMobileMenuOpen(false);
                    }}
                    className="text-sm text-rose-400 hover:text-rose-300 font-medium inline-flex items-center gap-1.5"
                  >
                    <LogOut className="w-4 h-4" />
                    Sign Out
                  </button>
                </div>
              ) : (
                <>
                  <Link
                    href="/login"
                    onClick={() => setMobileMenuOpen(false)}
                    className="w-full px-3 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold flex items-center justify-center gap-2"
                  >
                    <LogIn className="w-4 h-4" />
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
                        className="px-2 py-2 rounded-lg bg-slate-900 border border-slate-800 text-xs text-slate-300 hover:text-white"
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
