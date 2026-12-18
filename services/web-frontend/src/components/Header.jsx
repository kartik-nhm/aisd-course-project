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
  Wifi,
  Copy,
  Check,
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
    label: 'Patient',
    icon: HeartPulse,
    matchPrefix: '/patient',
    allowedRoles: ['patient', 'admin'],
    agentId: 'nav.group.patient',
    items: [
      {
        label: 'See a Doctor',
        description: 'Video call with a doctor',
        href: '/patient/consultation',
        icon: Video,
        agentId: 'nav.link.consultation',
      },
      {
        label: 'Health Chat',
        description: 'Ask about your symptoms',
        href: '/patient/chat',
        icon: MessageSquare,
        agentId: 'nav.link.ai-chat',
      },
      {
        label: 'My Records',
        description: 'Past visits and prescriptions',
        href: '/patient/records',
        icon: FileText,
        agentId: 'nav.link.records',
      },
      {
        label: 'My Profile',
        description: 'Your details and allergies',
        href: '/patient/profile',
        icon: UserCheck,
        agentId: 'nav.link.profile',
      },
      {
        label: 'Nearby Pharmacies',
        description: 'Find shops and medicines near you',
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
    allowedRoles: ['doctor', 'admin'],
    agentId: 'nav.group.doctor',
    items: [
      {
        label: 'Waiting Patients',
        description: 'Patient list, notes and prescriptions',
        href: '/doctor/queue',
        icon: Stethoscope,
        agentId: 'nav.link.doctor-hub',
      },
      {
        label: 'My Patients',
        description: 'All your patients',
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
    allowedRoles: ['pharmacist', 'admin'],
    agentId: 'nav.group.pharmacy',
    items: [
      {
        label: 'Health Alerts',
        description: 'Illnesses spreading near you',
        href: '/pharmacy/alerts',
        icon: Building2,
        agentId: 'nav.link.pharmacy-alerts',
      },
      {
        label: 'Medicine Stock',
        description: 'What is on your shelves',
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
  const [networkModalOpen, setNetworkModalOpen] = useState(false);
  const [networkInfo, setNetworkInfo] = useState(null);
  const [networkLoading, setNetworkLoading] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState('');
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
        setNetworkModalOpen(false);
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

  const openNetworkModal = async () => {
    setOpenNavGroup(null);
    setDemoMenuOpen(false);
    setProfileMenuOpen(false);
    setMobileMenuOpen(false);
    setNetworkModalOpen(true);
    setNetworkLoading(true);
    try {
      const res = await fetch(`${BACKEND_BASE_URL}/api/network/info`);
      if (res.ok) {
        const data = await res.json();
        setNetworkInfo(data);
      }
    } catch {
      // Leave fallback client-derived values visible
    } finally {
      setNetworkLoading(false);
    }
  };

  const handleCopyUrl = async (url) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        setCopiedUrl(url);
        setTimeout(() => setCopiedUrl(''), 1800);
      }
    } catch {
      // Ignore clipboard failures on insecure contexts
    }
  };

  const isOverviewActive = pathname === '/';
  const normalizedRole = String(user?.role || '').toLowerCase().trim();
  // Patients, doctors and pharmacists land on their own page, so only visitors and admins need a Home link.
  const showHomeLink = !user || normalizedRole === 'admin';
  const isGroupRestricted = (group) =>
    Boolean(user && normalizedRole && Array.isArray(group.allowedRoles) && !group.allowedRoles.includes(normalizedRole));
  // A signed-in person only sees the menus they can use (no greyed-out ones); visitors and admins see all.
  const visibleGroups = NAV_GROUPS.filter((group) => !isGroupRestricted(group));

  const navBase = 'min-h-12 px-4 rounded-xl text-lg font-semibold whitespace-nowrap inline-flex items-center gap-2 border-2';
  const navActive = 'bg-blue-50 text-blue-900 border-blue-700';
  const navIdle = 'bg-white text-slate-900 border-transparent hover:bg-slate-100';
  const secBtn = 'min-h-12 px-4 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-slate-900 text-lg font-semibold inline-flex items-center gap-2 whitespace-nowrap';

  return (
    <>
    <header className="sticky top-0 z-50 w-full bg-white border-b border-slate-200 shadow-sm">
      <div className="max-w-[1800px] w-full mx-auto px-4 sm:px-6">
        <div className="flex items-center justify-between min-h-[80px] gap-4 py-2">
          {/* Left: Brand + Grouped Desktop Navigation */}
          <div className="flex items-center gap-4 xl:gap-5 shrink-0">
            <Link href="/" className="flex items-center gap-3 shrink-0" aria-label="Smart Telehealth home">
              <svg viewBox="0 0 32 32" className="w-10 h-10 shrink-0" aria-hidden="true">
                <rect width="32" height="32" rx="8" className="fill-blue-700" />
                <path d="M13 7h6v6h6v6h-6v6h-6v-6H7v-6h6z" fill="#fff" />
              </svg>
              <span className="font-display font-bold text-xl text-slate-900 whitespace-nowrap hidden sm:inline">
                Smart Telehealth
              </span>
            </Link>

            <nav ref={navMenuRef} className="hidden min-[1680px]:flex items-center gap-2 shrink-0" aria-label="Primary">
              {showHomeLink && (
              <Link
                href="/"
                aria-current={isOverviewActive ? 'page' : undefined}
                data-agent-id="nav.link.overview"
                data-agent-action="navigate"
                data-agent-risk="read"
                data-agent-label="Navigate to Overview"
                className={`${navBase} ${isOverviewActive ? navActive : navIdle}`}
              >
                <Activity className="w-5 h-5 shrink-0" aria-hidden="true" />
                <span>Home</span>
              </Link>
              )}

              {visibleGroups.map((group) => {
                const GroupIcon = group.icon;
                const restricted = isGroupRestricted(group);
                const isGroupActive = !restricted && pathname.startsWith(group.matchPrefix);
                const isOpen = !restricted && openNavGroup === group.id;

                return (
                  <div key={group.id} className="relative">
                    <button
                      type="button"
                      disabled={restricted}
                      aria-disabled={restricted}
                      aria-expanded={isOpen}
                      aria-haspopup="menu"
                      title={restricted ? `${group.label} tools are disabled for ${user?.role} accounts` : undefined}
                      onClick={() => {
                        if (restricted) return;
                        setDemoMenuOpen(false);
                        setProfileMenuOpen(false);
                        setOpenNavGroup((prev) => (prev === group.id ? null : group.id));
                      }}
                      data-agent-id={group.agentId}
                      data-agent-action="toggle-nav-group"
                      data-agent-risk="read"
                      data-agent-label={`Toggle ${group.label} Menu`}
                      className={`${navBase} ${
                        restricted
                          ? 'opacity-50 text-slate-600 border-transparent cursor-not-allowed'
                          : isGroupActive || isOpen
                          ? navActive
                          : navIdle
                      }`}
                    >
                      <GroupIcon className="w-5 h-5 shrink-0" aria-hidden="true" />
                      <span>{group.label}</span>
                      <ChevronDown
                        className={`w-5 h-5 shrink-0 transition-transform duration-150 ${isOpen ? 'rotate-180' : ''}`}
                        aria-hidden="true"
                      />
                    </button>

                    {isOpen && (
                      <div
                        role="menu"
                        className="absolute left-0 top-full mt-2 w-80 bg-white border border-slate-300 rounded-2xl shadow-xl p-2 z-50 space-y-1"
                      >
                        {group.items.map((item) => {
                          const ItemIcon = item.icon;
                          const isItemActive = pathname.startsWith(item.href);
                          return (
                            <Link
                              key={item.href}
                              href={item.href}
                              role="menuitem"
                              aria-current={isItemActive ? 'page' : undefined}
                              onClick={() => setOpenNavGroup(null)}
                              data-agent-id={item.agentId}
                              data-agent-action="navigate"
                              data-agent-risk="read"
                              data-agent-label={`Navigate to ${item.label}`}
                              className={`flex items-start gap-3 px-3 py-3 min-h-12 rounded-xl border-2 ${
                                isItemActive
                                  ? 'bg-blue-50 text-blue-900 border-blue-700'
                                  : 'text-slate-900 hover:bg-slate-100 border-transparent'
                              }`}
                            >
                              <ItemIcon
                                className={`w-6 h-6 mt-0.5 shrink-0 ${isItemActive ? 'text-blue-800' : 'text-slate-700'}`}
                                aria-hidden="true"
                              />
                              <div className="min-w-0">
                                <div className="text-lg font-semibold leading-tight">{item.label}</div>
                                <div className="text-base text-slate-700 leading-snug mt-0.5">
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
              {normalizedRole === 'patient' && (
                <Link
                  href="/patient/pharmacies"
                  aria-current={pathname.startsWith('/patient/pharmacies') ? 'page' : undefined}
                  data-agent-id="nav.link.nearby-pharmacies-bar"
                  data-agent-action="navigate"
                  data-agent-risk="read"
                  data-agent-label="Navigate to Nearby Pharmacies"
                  className={`${navBase} ${pathname.startsWith('/patient/pharmacies') ? navActive : navIdle}`}
                >
                  <MapPin className="w-5 h-5 shrink-0" aria-hidden="true" />
                  <span>Nearby Pharmacies</span>
                </Link>
              )}
            </nav>
          </div>

          {/* Right: Assistant, connection status, account, mobile toggle */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={toggleCopilot}
              data-agent-id="copilot.btn.toggle"
              data-agent-action="toggle-copilot"
              data-agent-risk="read"
              data-agent-label="Toggle AI Copilot Drawer"
              aria-pressed={copilotOpen}
              className={`min-h-12 px-4 rounded-xl border-2 text-lg font-semibold inline-flex items-center gap-2 whitespace-nowrap ${
                copilotOpen
                  ? 'bg-blue-700 border-blue-700 text-white'
                  : 'bg-white hover:bg-blue-50 border-blue-700 text-blue-900'
              }`}
              title="Open the Health Assistant"
            >
              <Sparkles className="w-5 h-5 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">Ask Assistant</span>
            </button>

            {/* Connection status + device-sharing trigger */}
            <button
              type="button"
              onClick={openNetworkModal}
              data-agent-id="nav.btn.network-connect"
              data-agent-action="open-network-connect"
              data-agent-risk="read"
              data-agent-label="API Status and Connect Network Devices"
              className={`${online ? 'hidden' : 'hidden sm:inline-flex'} min-h-12 items-center gap-2 px-3 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-base font-semibold text-slate-900 whitespace-nowrap`}
              title={online ? 'Connected. Press to share this app with other devices.' : 'Offline. Press for help.'}
              aria-label={online ? 'Connected. Share with other devices' : 'Offline. Share with other devices'}
            >
              <span
                className={`w-3 h-3 rounded-full shrink-0 ${online ? 'bg-emerald-600' : 'bg-red-700'}`}
                aria-hidden="true"
              />
              <span>{online ? 'Connected' : 'Offline'}</span>
              <Wifi className="w-5 h-5 text-slate-700" aria-hidden="true" />
            </button>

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
                  className={secBtn}
                >
                  <UserCheck className="w-5 h-5 text-blue-800 shrink-0" aria-hidden="true" />
                  <span className="max-w-[140px] truncate">{user.name}</span>
                  <ChevronDown
                    className={`w-5 h-5 transition-transform duration-150 ${profileMenuOpen ? 'rotate-180' : ''}`}
                    aria-hidden="true"
                  />
                </button>

                {profileMenuOpen && (
                  <div
                    role="menu"
                    className="absolute right-0 top-full mt-2 w-72 bg-white border border-slate-300 rounded-2xl shadow-xl p-2 z-50"
                  >
                    <div className="px-3 py-2 border-b border-slate-200 mb-2">
                      <div className="text-lg font-semibold text-slate-900 truncate">{user.name}</div>
                      {(user.email || user.phone) && (
                        <div className="text-base text-slate-700 truncate mt-0.5">
                          {user.email || user.phone}
                        </div>
                      )}
                      <div className="mt-2 inline-flex items-center px-2 py-0.5 rounded bg-blue-50 text-blue-900 border border-blue-200 text-base font-semibold capitalize">
                        {user.role}
                      </div>
                    </div>

                    {normalizedRole === 'patient' && (
                      <Link
                        href="/patient/profile"
                        role="menuitem"
                        onClick={() => setProfileMenuOpen(false)}
                        data-agent-id="auth.link.profile"
                        data-agent-action="navigate"
                        data-agent-risk="read"
                        data-agent-label="Open Profile & Allergies"
                        className="w-full min-h-12 text-left px-3 py-2 rounded-xl text-lg font-semibold text-slate-900 hover:bg-slate-100 flex items-center gap-3 mb-1"
                      >
                        <UserCheck className="w-6 h-6 text-blue-800 shrink-0" aria-hidden="true" />
                        <span>My Profile</span>
                      </Link>
                    )}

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
                      className="w-full min-h-12 text-left px-3 py-2 rounded-xl text-lg font-semibold text-red-800 hover:bg-red-50 flex items-center gap-3"
                    >
                      <LogOut className="w-6 h-6 shrink-0" aria-hidden="true" />
                      <span>Sign out</span>
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="hidden items-center gap-2 relative shrink-0" ref={demoMenuRef}>
                <button
                  type="button"
                  aria-expanded={demoMenuOpen}
                  onClick={() => {
                    setOpenNavGroup(null);
                    setDemoMenuOpen((prev) => !prev);
                  }}
                  data-agent-id="auth.btn.demo-menu"
                  data-agent-action="open-demo-menu"
                  data-agent-risk="read"
                  data-agent-label="Open Demo Persona Menu"
                  className={secBtn}
                >
                  <span>Try a demo account</span>
                  <ChevronDown className={`w-5 h-5 ${demoMenuOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
                </button>
                {demoMenuOpen && (
                  <div className="absolute right-0 top-full mt-2 w-80 bg-white border border-slate-300 rounded-2xl shadow-xl p-2 z-50 space-y-1">
                    <div className="px-3 py-1 text-base text-slate-700 font-semibold">
                      Sign in with a sample account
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
                        className="w-full min-h-12 text-left px-3 py-2 rounded-xl text-lg font-semibold text-slate-900 hover:bg-slate-100 flex items-center justify-between gap-2 disabled:opacity-60"
                      >
                        <span>{switchingRole === persona.role ? 'Signing in...' : persona.label}</span>
                        <span className="text-base px-2 py-0.5 rounded bg-blue-50 text-blue-900 border border-blue-200">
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
                  className="min-h-12 px-5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-lg font-semibold inline-flex items-center gap-2 whitespace-nowrap"
                >
                  <LogIn className="w-5 h-5" aria-hidden="true" />
                  <span>Sign in</span>
                </Link>
              </div>
            )}

            {/* Mobile / Tablet Menu Button */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              className="min-[1680px]:hidden min-h-12 px-4 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-slate-900 text-lg font-semibold inline-flex items-center gap-2"
              aria-label="Toggle Navigation"
              aria-expanded={mobileMenuOpen}
            >
              {mobileMenuOpen ? <X className="w-6 h-6" aria-hidden="true" /> : <Menu className="w-6 h-6" aria-hidden="true" />}
              <span>{mobileMenuOpen ? 'Close' : 'Menu'}</span>
            </button>
          </div>
        </div>

        {/* Mobile / Tablet Grouped Navigation Menu */}
        {mobileMenuOpen && (
          <div className="min-[1680px]:hidden py-4 border-t border-slate-200 space-y-4 max-h-[calc(100vh-88px)] overflow-y-auto">
            {showHomeLink && (
            <Link
              href="/"
              onClick={() => setMobileMenuOpen(false)}
              aria-current={isOverviewActive ? 'page' : undefined}
              data-agent-id="nav.link.overview"
              data-agent-action="navigate"
              data-agent-risk="read"
              data-agent-label="Navigate to Overview"
              className={`flex items-center gap-3 px-4 min-h-14 rounded-xl text-xl font-semibold border-2 ${
                isOverviewActive ? navActive : 'bg-white text-slate-900 border-slate-200 hover:bg-slate-100'
              }`}
            >
              <Activity className="w-6 h-6 shrink-0" aria-hidden="true" />
              <span>Home</span>
            </Link>
            )}

            {visibleGroups.map((group) => {
              const restricted = isGroupRestricted(group);
              return (
                <div key={group.id} className="space-y-2">
                  <div className="px-1 text-lg font-bold text-slate-900">
                    {group.label}{restricted ? ` (not for ${user?.role} accounts)` : ''}
                  </div>
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const isActive = !restricted && pathname.startsWith(item.href);
                    if (restricted) {
                      return (
                        <div
                          key={item.href}
                          aria-disabled="true"
                          className="flex items-center gap-3 px-4 min-h-14 rounded-xl text-xl font-semibold text-slate-600 bg-slate-100 opacity-70 cursor-not-allowed select-none"
                        >
                          <Icon className="w-6 h-6 shrink-0" aria-hidden="true" />
                          <span>{item.label}</span>
                        </div>
                      );
                    }
                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        onClick={() => setMobileMenuOpen(false)}
                        aria-current={isActive ? 'page' : undefined}
                        data-agent-id={item.agentId}
                        data-agent-action="navigate"
                        data-agent-risk="read"
                        data-agent-label={`Navigate to ${item.label}`}
                        className={`flex items-center gap-3 px-4 min-h-14 rounded-xl text-xl font-semibold border-2 ${
                          isActive
                            ? navActive
                            : 'bg-white text-slate-900 border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        <Icon className="w-6 h-6 shrink-0" aria-hidden="true" />
                        <span>{item.label}</span>
                      </Link>
                    );
                  })}
                </div>
              );
            })}

            <div className="pt-4 border-t border-slate-200 space-y-3">
              {user ? (
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="text-lg">
                    <span className="text-slate-900 font-semibold">{user.name}</span>
                    <span className="ml-2 text-base px-2 py-0.5 rounded bg-blue-50 text-blue-900 border border-blue-200 capitalize">
                      {user.role}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      logout();
                      setMobileMenuOpen(false);
                    }}
                    className="min-h-12 px-5 rounded-xl bg-white border border-red-300 text-red-800 hover:bg-red-50 text-lg font-semibold inline-flex items-center gap-2"
                  >
                    <LogOut className="w-5 h-5" aria-hidden="true" />
                    Sign out
                  </button>
                </div>
              ) : (
                <>
                  <Link
                    href="/login"
                    onClick={() => setMobileMenuOpen(false)}
                    className="w-full min-h-14 px-5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xl font-semibold flex items-center justify-center gap-2"
                  >
                    <LogIn className="w-6 h-6" aria-hidden="true" />
                    Sign in or create account
                  </Link>
                  <div className="text-lg font-bold text-slate-900 pt-1">Try a demo account</div>
                  <div className="grid grid-cols-1 gap-2">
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
                        className="min-h-14 px-4 rounded-xl bg-white border border-slate-300 text-xl font-semibold text-slate-900 hover:bg-slate-100 text-left"
                      >
                        {persona.label}
                      </button>
                    ))}
                  </div>
                </>
              )}

              <button
                type="button"
                onClick={openNetworkModal}
                className="w-full min-h-14 px-5 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-lg font-semibold text-slate-900 flex items-center justify-center gap-2"
              >
                <Wifi className="w-5 h-5 text-slate-700" aria-hidden="true" />
                <span>Share with other devices ({online ? 'Connected' : 'Offline'})</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </header>

    {networkModalOpen && (
      <div
        className="fixed inset-0 z-[80] bg-slate-900/50 flex items-center justify-center p-4"
        onClick={() => setNetworkModalOpen(false)}
      >
        <div
          role="dialog"
          aria-label="Connect other devices"
          className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl bg-white border border-slate-300 shadow-2xl p-5 space-y-4 text-slate-900"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-start justify-between gap-3 border-b border-slate-200 pb-3">
            <div className="flex items-start gap-3">
              <div className="w-11 h-11 shrink-0 rounded-xl bg-blue-50 border border-blue-200 flex items-center justify-center text-blue-700">
                <Wifi className="w-6 h-6" aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-xl font-bold text-slate-900">Use this app on other devices</h2>
                <p className="text-base text-slate-700">
                  Type or copy one of these web addresses on a phone or tablet that uses the same Wi-Fi.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setNetworkModalOpen(false)}
              className="min-h-12 px-4 rounded-xl bg-white border border-slate-300 text-slate-900 hover:bg-slate-100 text-lg font-semibold inline-flex items-center gap-2 shrink-0"
              aria-label="Close network showcase dialog"
            >
              <X className="w-5 h-5" aria-hidden="true" />
              Close
            </button>
          </div>

          {networkLoading && !networkInfo ? (
            <div className="py-6 text-center text-lg text-slate-700">Looking for devices...</div>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-2">
                {[
                  {
                    label: 'Main address (works on all devices)',
                    url: networkInfo?.urls?.frontend || (typeof window !== 'undefined' ? window.location.origin : ''),
                  },
                  ...(networkInfo?.urls?.mdnsFrontend
                    ? [{ label: 'Name-based address (.local)', url: networkInfo.urls.mdnsFrontend }]
                    : []),
                ].map((entry) => (
                  <div
                    key={entry.label}
                    className="flex items-center justify-between gap-3 px-3 py-3 rounded-xl bg-slate-50 border border-slate-200"
                  >
                    <div className="min-w-0">
                      <div className="text-base font-semibold text-slate-900">{entry.label}</div>
                      <div className="text-base text-blue-900 break-all">{entry.url}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopyUrl(entry.url)}
                      className="min-h-12 px-4 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-lg font-semibold text-slate-900 inline-flex items-center gap-2 shrink-0"
                    >
                      {copiedUrl === entry.url ? <Check className="w-5 h-5 text-emerald-700" aria-hidden="true" /> : <Copy className="w-5 h-5" aria-hidden="true" />}
                      <span>{copiedUrl === entry.url ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                ))}
              </div>

              {networkInfo?.showcaseLinks && (
                <div>
                  <div className="text-lg font-bold text-slate-900 mb-2">
                    Quick links
                  </div>
                  <div className="grid grid-cols-1 gap-2">
                    {[
                      { name: 'Patient: See a doctor', href: networkInfo.showcaseLinks.patientConsultation },
                      { name: 'Doctor: Waiting patients', href: networkInfo.showcaseLinks.doctorQueue },
                      { name: 'Pharmacy: Health alerts', href: networkInfo.showcaseLinks.pharmacyAlerts },
                      { name: 'Sign in or switch user', href: networkInfo.showcaseLinks.login },
                    ].map((roleLink) => (
                      <div
                        key={roleLink.name}
                        className="flex items-center justify-between gap-2 px-3 py-3 rounded-xl bg-slate-50 border border-slate-200"
                      >
                        <div className="min-w-0">
                          <div className="text-lg font-semibold text-slate-900">{roleLink.name}</div>
                          <div className="text-base text-slate-700 break-all">{roleLink.href}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleCopyUrl(roleLink.href)}
                          className="min-h-12 px-4 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-lg font-semibold text-slate-900 inline-flex items-center gap-2 shrink-0"
                          title={`Copy ${roleLink.name} URL`}
                        >
                          {copiedUrl === roleLink.href ? <Check className="w-5 h-5 text-emerald-700" aria-hidden="true" /> : <Copy className="w-5 h-5" aria-hidden="true" />}
                          <span>{copiedUrl === roleLink.href ? 'Copied' : 'Copy'}</span>
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="rounded-xl bg-amber-50 border border-amber-300 px-4 py-3 text-base text-amber-900 space-y-1">
                <p>
                  Tip: the microphone and location may only work on a secure page. If they do not, type your pincode instead.
                </p>
                <p className="text-slate-800">
                  Server: <span className="break-all">{BACKEND_BASE_URL}</span>
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    )}
    </>
  );
}
