'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import Header from '@/components/Header';
import { BACKEND_BASE_URL } from '@/lib/runtime-config';
import { useAuth } from '@/lib/auth-context';
import {
  Package,
  Plus,
  Pencil,
  Trash2,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  Building2,
  ShieldAlert,
  ArrowUpRight,
  X,
  Flame,
} from 'lucide-react';

function getStockBadge(item) {
  const qty = Number(item.quantity ?? 0);
  const min = Number(item.minimumRequired ?? 20);
  if (qty <= 0) {
    return {
      label: 'Out of Stock',
      className: 'bg-rose-500/15 text-rose-400 border-rose-500/30',
    };
  }
  if (qty < min) {
    return {
      label: 'Low Stock',
      className: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    };
  }
  return {
    label: 'In Stock',
    className: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  };
}

function formatExpiry(expiryDate) {
  if (!expiryDate) return '—';
  const parsed = new Date(expiryDate);
  if (Number.isNaN(parsed.getTime())) return '—';
  return parsed.toISOString().slice(0, 10);
}

export default function PharmacyInventoryPage() {
  const { user, demoLogin, authFetch } = useAuth();
  const isPharmacist = Boolean(user && String(user.role || '').toLowerCase().includes('pharmacist'));

  const [pharmacies, setPharmacies] = useState([]);
  const [selectedEmail, setSelectedEmail] = useState('');
  const [deficitData, setDeficitData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [deficitLoading, setDeficitLoading] = useState(false);
  const [authBannerLoading, setAuthBannerLoading] = useState(false);
  const [actionError, setActionError] = useState('');
  const [actionNotice, setActionNotice] = useState('');

  // Modal state for Add / Edit
  const [modalOpen, setModalOpen] = useState(false);
  const [editingMedicine, setEditingMedicine] = useState(null);
  const [form, setForm] = useState({
    medicineName: '',
    quantity: '50',
    minimumRequired: '20',
    batchNumber: '',
    expiryDate: '',
  });
  const [saving, setSaving] = useState(false);
  const [restockingMed, setRestockingMed] = useState(null);

  const selectedPharmacy =
    pharmacies.find((p) => p.email?.toLowerCase() === selectedEmail.toLowerCase()) ||
    pharmacies[0] ||
    null;

  const inventory = Array.isArray(selectedPharmacy?.inventory) ? selectedPharmacy.inventory : [];

  const loadPharmacies = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${BACKEND_BASE_URL}/api/pharmacy/list`);
      const data = await res.json();
      const list = Array.isArray(data) ? data : data.pharmacies || data.stores || [];
      setPharmacies(list);

      setSelectedEmail((prev) => {
        if (prev && list.some((p) => p.email?.toLowerCase() === prev.toLowerCase())) {
          return prev;
        }
        if (user?.email && list.some((p) => p.email?.toLowerCase() === user.email.toLowerCase())) {
          return user.email;
        }
        return list[0]?.email || '';
      });
    } catch (err) {
      console.error('Failed to load pharmacies:', err);
      setActionError('Unable to load pharmacy stores from API Gateway.');
    } finally {
      setLoading(false);
    }
  }, [user?.email]);

  const loadDeficitCheck = useCallback(async (email) => {
    if (!email) {
      setDeficitData(null);
      return;
    }
    setDeficitLoading(true);
    try {
      const doFetch = authFetch || fetch;
      const res = await doFetch(
        `${BACKEND_BASE_URL}/api/pharmacy/inventory/deficit-check?email=${encodeURIComponent(email)}`
      );
      if (res.ok) {
        const data = await res.json();
        setDeficitData(data);
      } else {
        setDeficitData(null);
      }
    } catch (err) {
      console.error('Failed to run deficit check:', err);
    } finally {
      setDeficitLoading(false);
    }
  }, [authFetch]);

  useEffect(() => {
    loadPharmacies();
  }, [loadPharmacies]);

  useEffect(() => {
    if (selectedPharmacy?.email) {
      loadDeficitCheck(selectedPharmacy.email);
    }
  }, [selectedPharmacy?.email, loadDeficitCheck]);

  const handleDemoPharmacistLogin = async () => {
    setActionError('');
    setAuthBannerLoading(true);
    try {
      const data = await demoLogin('pharmacist');
      if (data?.user?.email) {
        setSelectedEmail(data.user.email);
      }
      setActionNotice('Signed in as Demo Pharmacist (Apollo). You can now manage shelf inventory.');
      await loadPharmacies();
    } catch (err) {
      setActionError(err.message || 'Demo pharmacist sign in failed');
    } finally {
      setAuthBannerLoading(false);
    }
  };

  const openAddModal = () => {
    setEditingMedicine(null);
    setForm({
      medicineName: '',
      quantity: '50',
      minimumRequired: '20',
      batchNumber: '',
      expiryDate: '',
    });
    setModalOpen(true);
  };

  const openEditModal = (item) => {
    setEditingMedicine(item.medicineName);
    setForm({
      medicineName: item.medicineName,
      quantity: String(item.quantity ?? 0),
      minimumRequired: String(item.minimumRequired ?? 20),
      batchNumber: item.batchNumber || '',
      expiryDate: formatExpiry(item.expiryDate) === '—' ? '' : formatExpiry(item.expiryDate),
    });
    setModalOpen(true);
  };

  const handleSaveItem = async (e) => {
    e.preventDefault();
    if (!selectedPharmacy?.email) return;
    setActionError('');
    setActionNotice('');
    setSaving(true);

    try {
      const targetEmail = selectedPharmacy.email;
      const payload = {
        email: targetEmail,
        medicineName: form.medicineName.trim(),
        quantity: Number(form.quantity),
        minimumRequired: Number(form.minimumRequired || 20),
        batchNumber: form.batchNumber.trim(),
        ...(form.expiryDate ? { expiryDate: form.expiryDate } : {}),
      };

      const url = editingMedicine
        ? `${BACKEND_BASE_URL}/api/pharmacy/inventory/items/${encodeURIComponent(editingMedicine)}`
        : `${BACKEND_BASE_URL}/api/pharmacy/inventory/items`;
      const method = editingMedicine ? 'PATCH' : 'POST';

      const res = await authFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));

      if (!res.ok) {
        throw new Error(data?.error || data?.message || `Request failed (${res.status})`);
      }

      setModalOpen(false);
      setActionNotice(
        editingMedicine
          ? `Updated "${editingMedicine}" shelf stock.`
          : `Added "${payload.medicineName}" to shelf inventory.`
      );
      await loadPharmacies();
      await loadDeficitCheck(targetEmail);
    } catch (err) {
      setActionError(err.message || 'Failed to save inventory item');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteItem = async (medicineName) => {
    if (!selectedPharmacy?.email) return;
    setActionError('');
    setActionNotice('');
    try {
      const targetEmail = selectedPharmacy.email;
      const res = await authFetch(
        `${BACKEND_BASE_URL}/api/pharmacy/inventory/items/${encodeURIComponent(medicineName)}?email=${encodeURIComponent(targetEmail)}`,
        {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: targetEmail }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || data?.message || `Delete failed (${res.status})`);
      }
      setActionNotice(`Removed "${medicineName}" from inventory.`);
      await loadPharmacies();
      await loadDeficitCheck(targetEmail);
    } catch (err) {
      setActionError(err.message || 'Failed to remove inventory item');
    }
  };

  const handleRestockDeficit = async (deficit) => {
    if (!selectedPharmacy?.email) return;
    setActionError('');
    setActionNotice('');
    setRestockingMed(deficit.medicineName);
    const targetEmail = selectedPharmacy.email;

    try {
      const existing = inventory.find(
        (item) =>
          item.medicineName.toLowerCase().includes(deficit.medicineName.toLowerCase()) ||
          deficit.medicineName.toLowerCase().includes(item.medicineName.toLowerCase())
      );

      let res;
      if (existing) {
        res = await authFetch(
          `${BACKEND_BASE_URL}/api/pharmacy/inventory/items/${encodeURIComponent(existing.medicineName)}`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              email: targetEmail,
              quantity: Number(existing.quantity || 0) + Number(deficit.suggestedRestockQuantity || 50),
            }),
          }
        );
      } else {
        res = await authFetch(`${BACKEND_BASE_URL}/api/pharmacy/inventory/items`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: targetEmail,
            medicineName: deficit.medicineName,
            quantity: Number(deficit.suggestedRestockQuantity || 50),
            minimumRequired: 20,
            batchNumber: `SURGE-${Date.now().toString().slice(-4)}`,
          }),
        });
      }

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || data?.message || `Restock failed (${res.status})`);
      }

      setActionNotice(
        `Restocked ${deficit.medicineName} (+${deficit.suggestedRestockQuantity} units).`
      );
      await loadPharmacies();
      await loadDeficitCheck(targetEmail);
    } catch (err) {
      setActionError(err.message || 'Unable to restock deficit');
    } finally {
      setRestockingMed(null);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col">
      <Header />

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-8">
        {/* Pharmacist Demo Auth Banner */}
        {!isPharmacist && (
          <div className="mb-6 p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <ShieldAlert className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-sm font-bold text-amber-200">
                  Pharmacist Authentication Required for Stock Mutations
                </h2>
                <p className="text-xs text-amber-300/80 mt-0.5">
                  Sign in as a pharmacist to add, update, delete, or restock surge deficit items.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleDemoPharmacistLogin}
              disabled={authBannerLoading}
              className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs shrink-0 transition disabled:opacity-50"
            >
              {authBannerLoading ? 'Signing in...' : 'Sign in as Demo Pharmacist (Apollo)'}
            </button>
          </div>
        )}

        {/* Header & Store Selector */}
        <div className="mb-8 flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-slate-800 pb-6">
          <div>
            <h1 className="text-2xl font-bold text-white tracking-tight flex items-center gap-2.5">
              <Package className="w-6 h-6 text-amber-400" />
              Pharmacy Shelf Inventory & Surge Deficit Control
            </h1>
            <p className="text-sm text-slate-400 mt-1 max-w-2xl">
              Manage regional pharmacy medicine stock levels, track batch expiry dates, and restock active disease surge deficits in one click.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2 bg-slate-900 border border-slate-800 rounded-xl px-3 py-2">
              <Building2 className="w-4 h-4 text-blue-400 shrink-0" />
              <select
                value={selectedPharmacy?.email || ''}
                onChange={(e) => setSelectedEmail(e.target.value)}
                className="bg-transparent text-xs font-semibold text-white focus:outline-none"
                aria-label="Select Pharmacy Store"
              >
                {pharmacies.length === 0 && <option value="">Loading stores...</option>}
                {pharmacies.map((p) => (
                  <option key={p.email} value={p.email} className="bg-slate-900 text-white">
                    {p.name} ({p.pincode})
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              onClick={() => {
                loadPharmacies();
                if (selectedPharmacy?.email) loadDeficitCheck(selectedPharmacy.email);
              }}
              className="p-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 hover:text-white transition"
              title="Refresh Inventory"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>

            <button
              type="button"
              onClick={openAddModal}
              disabled={!selectedPharmacy}
              className="px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-lg shadow-blue-600/20 transition disabled:opacity-50"
            >
              <Plus className="w-4 h-4" />
              Add Stock Item
            </button>

            <Link
              href="/pharmacy/alerts"
              className="px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 transition"
            >
              Surge Radar
              <ArrowUpRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        </div>

        {/* Feedback Banners */}
        {actionError && (
          <div className="mb-5 p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>{actionError}</span>
            </div>
            <button type="button" onClick={() => setActionError('')} className="text-rose-300 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {actionNotice && (
          <div className="mb-5 p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>{actionNotice}</span>
            </div>
            <button type="button" onClick={() => setActionNotice('')} className="text-emerald-300 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Left 2 Columns: Shelf Inventory Table */}
          <div className="lg:col-span-2 bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-bold text-white">
                  Current Shelf Inventory ({inventory.length} items)
                </h2>
                {selectedPharmacy && (
                  <p className="text-xs text-slate-400 mt-0.5">
                    {selectedPharmacy.name} · License {selectedPharmacy.licenseNumber} · Pincode{' '}
                    {selectedPharmacy.pincode}
                  </p>
                )}
              </div>
            </div>

            {loading ? (
              <div className="p-10 text-center text-xs text-slate-400">Loading store inventory...</div>
            ) : inventory.length === 0 ? (
              <div className="p-10 text-center">
                <Package className="w-10 h-10 text-slate-600 mx-auto mb-3" />
                <p className="text-sm font-semibold text-slate-300">No medicines logged in shelf inventory</p>
                <p className="text-xs text-slate-500 mt-1">
                  Click &quot;Add Stock Item&quot; or restock from the Surge Deficit Check panel.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-950/70 border-b border-slate-800 text-slate-400 font-mono">
                    <tr>
                      <th className="p-3.5">Medicine</th>
                      <th className="p-3.5">Quantity</th>
                      <th className="p-3.5">Min Req</th>
                      <th className="p-3.5">Batch #</th>
                      <th className="p-3.5">Expiry</th>
                      <th className="p-3.5">Status</th>
                      <th className="p-3.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800">
                    {inventory.map((item) => {
                      const badge = getStockBadge(item);
                      return (
                        <tr key={item.medicineName} className="hover:bg-slate-800/30">
                          <td className="p-3.5 font-semibold text-white">{item.medicineName}</td>
                          <td className="p-3.5 font-mono text-slate-200">{item.quantity ?? 0}</td>
                          <td className="p-3.5 font-mono text-slate-400">{item.minimumRequired ?? 20}</td>
                          <td className="p-3.5 font-mono text-slate-400">{item.batchNumber || '—'}</td>
                          <td className="p-3.5 font-mono text-slate-400">{formatExpiry(item.expiryDate)}</td>
                          <td className="p-3.5">
                            <span
                              className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-semibold border ${badge.className}`}
                            >
                              {badge.label}
                            </span>
                          </td>
                          <td className="p-3.5 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => openEditModal(item)}
                                className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition"
                                title="Edit Stock"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteItem(item.medicineName)}
                                className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-600/20 text-slate-300 hover:text-rose-400 transition"
                                title="Remove Stock"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Right Column: Live Surge Deficit Check */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-white flex items-center gap-2">
                <Flame className="w-4 h-4 text-rose-400" />
                Live Surge Deficit Check
              </h2>
              {deficitData && (
                <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-slate-300">
                  PIN {deficitData.pincode}
                </span>
              )}
            </div>

            {deficitLoading ? (
              <div className="text-xs text-slate-400 py-6 text-center">Evaluating regional surge demand...</div>
            ) : !deficitData ? (
              <div className="text-xs text-slate-500 py-6 text-center">
                Select a pharmacy store to analyze regional surge stock deficits.
              </div>
            ) : (
              <>
                <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between text-xs">
                  <span className="text-slate-400">Active Regional Surges:</span>
                  <span className="font-mono font-bold text-amber-400">
                    {deficitData.activeSurgesCount ?? 0}
                  </span>
                </div>

                {deficitData.analysis?.deficits?.length > 0 ? (
                  <div className="space-y-2.5">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-rose-400">
                      Action Required ({deficitData.analysis.deficits.length} deficits)
                    </div>
                    {deficitData.analysis.deficits.map((def) => (
                      <div
                        key={def.medicineName}
                        className="p-3.5 rounded-xl bg-slate-950 border border-rose-500/30 space-y-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="text-xs font-bold text-white">{def.medicineName}</div>
                            <div className="text-[11px] text-slate-400 mt-0.5">
                              Current: <span className="font-mono text-rose-300">{def.currentStock}</span> ·
                              Suggested: <span className="font-mono text-emerald-400">+{def.suggestedRestockQuantity}</span>
                            </div>
                          </div>
                          <span
                            className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded ${
                              def.urgency === 'CRITICAL'
                                ? 'bg-rose-500/20 text-rose-300'
                                : 'bg-amber-500/20 text-amber-300'
                            }`}
                          >
                            {def.urgency}
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={restockingMed === def.medicineName}
                          onClick={() => handleRestockDeficit(def)}
                          className="w-full py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition disabled:opacity-50"
                        >
                          {restockingMed === def.medicineName ? 'Restocking...' : 'Restock Deficit'}
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>All surge-recommended essential medicines are sufficiently stocked.</span>
                  </div>
                )}

                {deficitData.analysis?.satisfied?.length > 0 && (
                  <div className="space-y-1.5 pt-2 border-t border-slate-800">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400">
                      Sufficient Stock ({deficitData.analysis.satisfied.length})
                    </div>
                    {deficitData.analysis.satisfied.map((sat) => (
                      <div
                        key={sat.medicineName}
                        className="px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 flex items-center justify-between text-xs"
                      >
                        <span className="text-slate-300">{sat.medicineName}</span>
                        <span className="font-mono text-emerald-400">{sat.currentStock} units</span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </main>

      {/* Add / Edit Stock Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="max-w-md w-full bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-white">
                {editingMedicine ? `Update ${editingMedicine}` : 'Add Medicine to Inventory'}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveItem} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1">Medicine Name</label>
                <input
                  type="text"
                  value={form.medicineName}
                  onChange={(e) => setForm((p) => ({ ...p, medicineName: e.target.value }))}
                  disabled={Boolean(editingMedicine)}
                  required
                  placeholder="Paracetamol 650mg"
                  className="w-full px-3.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm text-white disabled:opacity-60 focus:outline-none focus:border-blue-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">Quantity</label>
                  <input
                    type="number"
                    min="0"
                    value={form.quantity}
                    onChange={(e) => setForm((p) => ({ ...p, quantity: e.target.value }))}
                    required
                    className="w-full px-3.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm text-white focus:outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">Min Required</label>
                  <input
                    type="number"
                    min="0"
                    value={form.minimumRequired}
                    onChange={(e) => setForm((p) => ({ ...p, minimumRequired: e.target.value }))}
                    required
                    className="w-full px-3.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm text-white focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">Batch Number</label>
                  <input
                    type="text"
                    value={form.batchNumber}
                    onChange={(e) => setForm((p) => ({ ...p, batchNumber: e.target.value }))}
                    placeholder="BATCH-2026A"
                    className="w-full px-3.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm text-white focus:outline-none focus:border-blue-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1">Expiry Date</label>
                  <input
                    type="date"
                    value={form.expiryDate}
                    onChange={(e) => setForm((p) => ({ ...p, expiryDate: e.target.value }))}
                    className="w-full px-3.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-sm text-white focus:outline-none focus:border-blue-500"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold disabled:opacity-50"
                >
                  {saving ? 'Saving...' : editingMedicine ? 'Update Stock' : 'Add Stock'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
