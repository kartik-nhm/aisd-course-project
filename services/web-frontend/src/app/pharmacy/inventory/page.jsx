'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import Link from 'next/link';
import Header from '@/components/Header';
import { BACKEND_BASE_URL } from '@/lib/runtime-config';
import { useAuth } from '@/lib/auth-context';
import { useCopilot, toAgentSlug } from '@/lib/copilot-context';
import {
  useVacpEntity,
  useVacpState,
  useVacpAction,
  useVacpDataHandle,
} from '@/lib/vacp/VacpProvider';
import { inspectBackendOrLocalData } from '@/lib/vacp/schema';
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
      label: 'Out of stock',
      className: 'bg-red-50 text-red-900 border-red-300',
    };
  }
  if (qty < min) {
    return {
      label: 'Low stock',
      className: 'bg-amber-50 text-amber-900 border-amber-300',
    };
  }
  return {
    label: 'In stock',
    className: 'bg-emerald-50 text-emerald-900 border-emerald-300',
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
  const { registerTool } = useCopilot();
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
  const [deficitFilter, setDeficitFilter] = useState('ALL'); // 'ALL' | 'CRITICAL' | 'MODERATE' | 'EXPIRING_SOON'

  const selectedPharmacy =
    pharmacies.find((p) => p.email?.toLowerCase() === selectedEmail.toLowerCase()) ||
    pharmacies[0] ||
    null;

  const inventory = useMemo(
    () => (Array.isArray(selectedPharmacy?.inventory) ? selectedPharmacy.inventory : []),
    [selectedPharmacy?.inventory]
  );
  const inventoryRef = useRef(inventory);
  inventoryRef.current = inventory;
  const allDeficits = Array.isArray(deficitData?.analysis?.deficits)
    ? deficitData.analysis.deficits
    : [];
  const filteredDeficits = allDeficits.filter((def) => {
    if (deficitFilter === 'ALL') return true;
    if (deficitFilter === 'EXPIRING_SOON') {
      return inventory.some((item) => {
        if (!item.expiryDate) return false;
        const diffDays = (new Date(item.expiryDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24);
        return (
          diffDays <= 30 &&
          item.medicineName?.toLowerCase().includes(String(def.medicineName || '').toLowerCase())
        );
      });
    }
    return String(def.urgency || '').toUpperCase() === deficitFilter;
  });
  const criticalOutOfStockCount = inventory.filter((item) => Number(item.quantity ?? 0) <= 0).length;

  const loadPharmacies = useCallback(async () => {
    setLoading(true);
    try {
      // Signed-in pharmacists get their own store's email back; only stores with an email can be managed.
      const res = await authFetch(`${BACKEND_BASE_URL}/api/pharmacy/list`);
      const data = await res.json();
      const allStores = Array.isArray(data) ? data : data.pharmacies || data.stores || [];
      const list = allStores.filter((p) => p.email);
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
  }, [user?.email, authFetch]);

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

  useEffect(() => {
    return registerTool({
      name: 'ui_prefill_restock_modal',
      description: 'Open and prefill the Add/Update Stock Item modal for a medicine.',
      risk: 'write',
      targetAgentId: 'inventory.btn.add-item',
      parametersSchema: {
        type: 'object',
        properties: {
          medicineName: { type: 'string' },
          quantity: { type: 'number' },
          minimumRequired: { type: 'number' },
          batchNumber: { type: 'string' },
          expiryDate: { type: 'string' },
        },
        required: ['medicineName', 'quantity'],
      },
      handler: async ({
        medicineName,
        quantity = 50,
        minimumRequired = 20,
        batchNumber = '',
        expiryDate = '',
      } = {}) => {
        const currentInventory = inventoryRef.current;
        const cleanName = String(medicineName || '').trim();
        const existing = currentInventory.find(
          (item) => item.medicineName?.toLowerCase() === cleanName.toLowerCase()
        );
        if (existing) {
          setEditingMedicine(existing.medicineName);
          setForm({
            medicineName: existing.medicineName,
            quantity: String(Number(existing.quantity || 0) + Number(quantity || 0)),
            minimumRequired: String(existing.minimumRequired ?? minimumRequired),
            batchNumber: batchNumber || existing.batchNumber || '',
            expiryDate: expiryDate || (formatExpiry(existing.expiryDate) === '—' ? '' : formatExpiry(existing.expiryDate)),
          });
        } else {
          setEditingMedicine(null);
          setForm({
            medicineName: cleanName,
            quantity: String(quantity ?? 50),
            minimumRequired: String(minimumRequired ?? 20),
            batchNumber: batchNumber || `BATCH-${Date.now().toString().slice(-4)}`,
            expiryDate: expiryDate || '',
          });
        }
        setModalOpen(true);
        return { opened: true, mode: existing ? 'edit' : 'add', medicineName: cleanName };
      },
    });
  }, [registerTool]);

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

  // VACP Entities, State, Data Handle & Semantic Actions
  useVacpEntity({
    id: 'inventory.portal',
    kind: 'portal',
    title: 'Pharmacy Shelf Inventory & Deficit Control',
    description: 'Manage shelf stock levels, batch expiry dates, and surge-driven medicine restocking.',
    edges: [
      { to: 'inventory.select.store', relation: 'contains' },
      { to: 'inventory.table.stock', relation: 'contains' },
      { to: 'inventory.panel.deficit', relation: 'contains' },
      { to: 'inventory.modal.restock', relation: 'contains' },
    ],
  });

  useVacpEntity({
    id: 'inventory.select.store',
    kind: 'control',
    title: 'Pharmacy Store Selector',
    description: 'Select active pharmacy store to inspect shelf stock and regional surge deficits.',
    domAgentId: 'inventory.select.pharmacy',
    edges: [
      { to: 'inventory.table.stock', relation: 'filters' },
      { to: 'inventory.panel.deficit', relation: 'filters' },
    ],
  });

  useVacpEntity({
    id: 'inventory.panel.deficit',
    kind: 'view',
    title: 'Live Surge Deficit Check Panel',
    description: 'Essential medicines falling below surge-adjusted minimum thresholds.',
    domAgentId: 'inventory.btn.restock',
    edges: [{ to: 'inventory.modal.restock', relation: 'triggers' }],
  });

  useVacpEntity({
    id: 'inventory.table.stock',
    kind: 'table',
    title: 'Current Shelf Inventory Table',
    description: 'Store shelf inventory batches, quantities, and expiry status.',
    dataHandleId: 'pharmacy_inventory_ds',
  });

  useVacpEntity({
    id: 'inventory.modal.restock',
    kind: 'form',
    title: 'Add / Update Stock Modal',
    description: 'Form modal for adding or updating shelf medicine stock.',
    domAgentId: 'inventory.modal.submit',
  });

  useVacpState('selectedPharmacySlug', selectedPharmacy ? toAgentSlug(selectedPharmacy.email || selectedPharmacy.name) : '', {
    bucket: 'selections',
    onRollback: (prevSlug) => {
      const match = pharmacies.find(
        (p) => toAgentSlug(p.email || p.name) === String(prevSlug || '')
      );
      if (match?.email) setSelectedEmail(match.email);
    },
  });
  useVacpState('deficitFilter', deficitFilter, {
    bucket: 'params',
    onRollback: (prevVal) => setDeficitFilter(String(prevVal || 'ALL')),
  });
  useVacpState('activeDeficitCount', allDeficits.length, { bucket: 'summaryMetrics' });
  useVacpState('criticalOutOfStockCount', criticalOutOfStockCount, { bucket: 'summaryMetrics' });

  const inventorySchema = {
    dataHandleId: 'pharmacy_inventory_ds',
    description: 'Store medicine inventory queryable by medicineName, quantity, minimumRequired, expiryDate, isExpired, and deficitUrgency.',
    piiPolicy: 'no_pii',
    fields: [
      { name: 'medicineName', type: 'string' },
      { name: 'quantity', type: 'number' },
      { name: 'minimumRequired', type: 'number' },
      { name: 'batchNumber', type: 'string' },
      { name: 'expiryDate', type: 'string' },
      { name: 'isExpired', type: 'boolean' },
      { name: 'deficitUrgency', type: 'string' },
    ],
  };

  useVacpDataHandle('pharmacy_inventory_ds', {
    schema: inventorySchema,
    queryFn: (query) => {
      const nowMs = Date.now();
      const rows = inventory.map((item) => {
        const deficitMatch = allDeficits.find(
          (d) =>
            d.medicineName?.toLowerCase().includes(String(item.medicineName || '').toLowerCase()) ||
            String(item.medicineName || '').toLowerCase().includes(String(d.medicineName || '').toLowerCase())
        );
        const expiryMs = item.expiryDate ? new Date(item.expiryDate).getTime() : null;
        return {
          medicineName: item.medicineName,
          quantity: Number(item.quantity ?? 0),
          minimumRequired: Number(item.minimumRequired ?? 20),
          batchNumber: item.batchNumber || '',
          expiryDate: formatExpiry(item.expiryDate),
          isExpired: Boolean(expiryMs && !Number.isNaN(expiryMs) && expiryMs < nowMs),
          deficitUrgency: deficitMatch?.urgency || (Number(item.quantity ?? 0) < Number(item.minimumRequired ?? 20) ? 'MODERATE' : 'SUFFICIENT'),
        };
      });
      return inspectBackendOrLocalData({
        backendBaseUrl: BACKEND_BASE_URL,
        authFetch,
        query: { ...query, pharmacySlug: selectedPharmacy ? toAgentSlug(selectedPharmacy.email || selectedPharmacy.name) : undefined },
        localRows: rows,
        schema: inventorySchema,
      });
    },
  });

  useVacpAction({
    id: 'inventory.filter_deficits',
    targetRef: 'inventory.panel.deficit',
    title: 'Filter Surge Deficits',
    description: 'Filter the surge deficit panel by urgency (ALL, CRITICAL, MODERATE, EXPIRING_SOON).',
    risk: 'read',
    parametersSchema: {
      type: 'object',
      properties: {
        urgency: { type: 'string', enum: ['ALL', 'CRITICAL', 'MODERATE', 'EXPIRING_SOON'] },
      },
      required: ['urgency'],
    },
    handler: async ({ urgency = 'ALL' }) => {
      setDeficitFilter(urgency);
      return { deficitFilter: urgency };
    },
  });

  useVacpAction({
    id: 'inventory.prefill_restock',
    targetRef: 'inventory.modal.restock',
    title: 'Prefill Restock Modal',
    description: 'Open and prefill the Add/Update Stock modal with deficit-calculated restock quantity.',
    risk: 'read',
    domAgentId: 'inventory.btn.add-item',
    enabled: Boolean(selectedPharmacy),
    disabledReason: !selectedPharmacy ? 'No pharmacy store selected' : null,
    parametersSchema: {
      type: 'object',
      properties: {
        medicineName: { type: 'string' },
        quantity: { type: 'number' },
        minimumRequired: { type: 'number' },
        batchNumber: { type: 'string' },
      },
      required: ['medicineName'],
    },
    handler: async ({ medicineName, quantity, minimumRequired = 20, batchNumber = '' }) => {
      const cleanName = String(medicineName || '').trim();
      const deficitMatch = allDeficits.find(
        (d) => d.medicineName?.toLowerCase() === cleanName.toLowerCase()
      );
      const suggestedDelta = Number(quantity ?? deficitMatch?.suggestedRestockQuantity ?? 50);
      const existing = inventory.find(
        (item) => item.medicineName?.toLowerCase() === cleanName.toLowerCase()
      );
      if (existing) {
        setEditingMedicine(existing.medicineName);
        setForm({
          medicineName: existing.medicineName,
          quantity: String(Number(existing.quantity || 0) + suggestedDelta),
          minimumRequired: String(existing.minimumRequired ?? minimumRequired),
          batchNumber: batchNumber || existing.batchNumber || '',
          expiryDate: formatExpiry(existing.expiryDate) === '—' ? '' : formatExpiry(existing.expiryDate),
        });
      } else {
        setEditingMedicine(null);
        setForm({
          medicineName: cleanName,
          quantity: String(suggestedDelta),
          minimumRequired: String(minimumRequired),
          batchNumber: batchNumber || `SURGE-${Date.now().toString().slice(-4)}`,
          expiryDate: '',
        });
      }
      setModalOpen(true);
      return { opened: true, mode: existing ? 'edit' : 'add', medicineName: cleanName, targetQuantity: existing ? Number(existing.quantity || 0) + suggestedDelta : suggestedDelta };
    },
  });

  useVacpAction({
    id: 'inventory.commit_restock',
    targetRef: 'inventory.modal.restock',
    title: 'Commit Shelf Stock Restock',
    description: 'Persist a shelf inventory addition or restock delta to the backend store.',
    risk: 'write',
    idempotent: true,
    domAgentId: 'inventory.modal.submit',
    enabled: Boolean(selectedPharmacy?.email),
    disabledReason: !selectedPharmacy?.email ? 'Select a pharmacy store before committing stock' : null,
    parametersSchema: {
      type: 'object',
      properties: {
        medicineName: { type: 'string' },
        deltaQuantity: { type: 'number' },
        quantity: { type: 'number' },
        minimumRequired: { type: 'number' },
        batchNumber: { type: 'string' },
      },
      required: ['medicineName'],
    },
    handler: async ({ medicineName, deltaQuantity, quantity, minimumRequired = 20, batchNumber = '' }) => {
      const targetEmail = selectedPharmacy?.email;
      const cleanName = String(medicineName || '').trim();
      const existing = inventory.find(
        (item) =>
          item.medicineName?.toLowerCase() === cleanName.toLowerCase() ||
          item.medicineName?.toLowerCase().includes(cleanName.toLowerCase())
      );
      const delta = Number(deltaQuantity ?? 50);
      const finalQty =
        typeof quantity === 'number'
          ? quantity
          : existing
          ? Number(existing.quantity || 0) + delta
          : delta;

      const url = existing
        ? `${BACKEND_BASE_URL}/api/pharmacy/inventory/items/${encodeURIComponent(existing.medicineName)}`
        : `${BACKEND_BASE_URL}/api/pharmacy/inventory/items`;
      const method = existing ? 'PATCH' : 'POST';

      const res = await authFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: targetEmail,
          medicineName: existing ? existing.medicineName : cleanName,
          quantity: finalQty,
          minimumRequired: Number(existing?.minimumRequired ?? minimumRequired),
          batchNumber: batchNumber || existing?.batchNumber || `SURGE-${Date.now().toString().slice(-4)}`,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error || data?.message || `Stock commit failed (HTTP ${res.status})`);
      }
      setModalOpen(false);
      setActionNotice(`Committed stock for ${existing ? existing.medicineName : cleanName} (qty: ${finalQty}).`);
      await loadPharmacies();
      await loadDeficitCheck(targetEmail);
      return { ok: true, medicineName: existing ? existing.medicineName : cleanName, quantity: finalQty };
    },
  });

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <Header />

      <main className="flex-1 max-w-6xl w-full mx-auto px-5 sm:px-8 py-10">
        {/* Pharmacist Demo Auth Banner */}
        {!isPharmacist && (
          <div className="mb-6 p-5 rounded-2xl bg-amber-50 border border-amber-300 text-amber-900 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <ShieldAlert className="w-7 h-7 text-amber-900 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-xl font-semibold text-amber-900">
                  Please sign in as a pharmacist to change stock
                </h2>
                <p className="text-lg text-amber-900 mt-1">
                  You need to sign in to add, change, remove or restock medicines.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleDemoPharmacistLogin}
              disabled={authBannerLoading}
              className="min-h-12 px-5 text-lg font-semibold rounded-xl bg-blue-700 hover:bg-blue-800 text-white shrink-0 transition disabled:opacity-50"
            >
              {authBannerLoading ? 'Signing in...' : 'Sign in as demo pharmacist (Apollo)'}
            </button>
          </div>
        )}

        {/* Header & Store Selector */}
        <div className="mb-8 flex flex-col gap-6 border-b border-slate-200 pb-8">
          <div>
            <h1 className="text-3xl sm:text-4xl font-semibold text-slate-900 flex items-center gap-3">
              <Package className="w-8 h-8 text-blue-700" />
              Your medicine stock
            </h1>
            <p className="text-lg text-slate-700 mt-3 max-w-3xl leading-relaxed">
              See how many of each medicine is on your shelf, add new medicines, and restock the ones that are
              running low.
            </p>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label htmlFor="inventory-store-select" className="block text-base font-medium text-slate-900 mb-1">
                Your pharmacy
              </label>
              <div className="flex items-center gap-2 bg-white border-2 border-slate-300 rounded-xl px-4 min-h-12">
                <Building2 className="w-5 h-5 text-blue-700 shrink-0" />
                <select
                  id="inventory-store-select"
                  value={selectedPharmacy?.email || ''}
                  onChange={(e) => setSelectedEmail(e.target.value)}
                  data-agent-id="inventory.select.pharmacy"
                  data-agent-action="select-pharmacy"
                  data-agent-risk="read"
                  data-agent-label="Select Pharmacy Store"
                  className="bg-transparent text-lg font-semibold text-slate-900 focus:outline-none min-h-12"
                  aria-label="Select Pharmacy Store"
                >
                  {pharmacies.length === 0 && (
                    <option value="">
                      {loading ? 'Loading stores...' : 'Pharmacist sign-in required'}
                    </option>
                  )}
                  {pharmacies.map((p) => (
                    <option key={p.email} value={p.email} className="bg-white text-slate-900">
                      {p.name} ({p.pincode})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                loadPharmacies();
                if (selectedPharmacy?.email) loadDeficitCheck(selectedPharmacy.email);
              }}
              data-agent-id="inventory.btn.refresh"
              data-agent-action="refresh-inventory"
              data-agent-risk="read"
              data-agent-label="Refresh Inventory"
              className="min-h-12 px-5 text-lg font-semibold rounded-xl bg-white hover:bg-slate-100 border-2 border-slate-300 text-slate-900 inline-flex items-center gap-2 transition"
              title="Refresh Inventory"
            >
              <RefreshCw className={`w-5 h-5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>

            <button
              type="button"
              onClick={openAddModal}
              disabled={!selectedPharmacy}
              data-agent-id="inventory.btn.add-item"
              data-agent-action="open-add-medicine"
              data-agent-risk="write"
              data-agent-label="Add Stock Item"
              className="min-h-12 px-5 text-lg font-semibold rounded-xl bg-blue-700 hover:bg-blue-800 text-white inline-flex items-center gap-2 transition disabled:opacity-50"
            >
              <Plus className="w-5 h-5" />
              Add a medicine
            </button>

            <Link
              href="/pharmacy/alerts"
              className="min-h-12 px-5 text-lg font-semibold rounded-xl bg-white hover:bg-slate-100 border-2 border-slate-300 text-slate-900 inline-flex items-center gap-2 transition"
            >
              See disease alerts
              <ArrowUpRight className="w-5 h-5" />
            </Link>
          </div>
        </div>

        {/* Feedback Banners */}
        {actionError && (
          <div role="alert" className="mb-5 p-4 rounded-2xl bg-red-50 border border-red-300 text-red-900 text-lg flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <AlertTriangle className="w-6 h-6 text-red-900 shrink-0" />
              <span>{actionError}</span>
            </div>
            <button
              type="button"
              onClick={() => setActionError('')}
              className="min-h-12 min-w-12 inline-flex items-center justify-center rounded-xl text-red-900 hover:bg-red-100"
              aria-label="Dismiss"
            >
              <X className="w-6 h-6" />
            </button>
          </div>
        )}

        {actionNotice && (
          <div role="status" className="mb-5 p-4 rounded-2xl bg-emerald-50 border border-emerald-300 text-emerald-900 text-lg flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <CheckCircle2 className="w-6 h-6 text-emerald-900 shrink-0" />
              <span>{actionNotice}</span>
            </div>
            <button
              type="button"
              onClick={() => setActionNotice('')}
              className="min-h-12 min-w-12 inline-flex items-center justify-center rounded-xl text-emerald-900 hover:bg-emerald-100"
              aria-label="Dismiss"
            >
              <X className="w-6 h-6" />
            </button>
          </div>
        )}

        <div className="flex flex-col gap-8">
          {/* Running low: the main thing to act on */}
          <section aria-label="Medicines running low" className="bg-white border border-slate-200 rounded-2xl p-6 flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-2xl font-semibold text-slate-900 flex items-center gap-2">
                <Flame className="w-6 h-6 text-red-700" />
                Running low
              </h2>
              {deficitData && (
                <span className="text-base font-semibold px-3 py-1 rounded-lg bg-slate-100 border border-slate-300 text-slate-900">
                  Area {deficitData.pincode}
                </span>
              )}
            </div>

            {deficitLoading ? (
              <div className="text-lg text-slate-700 py-6 text-center">Checking which medicines you need...</div>
            ) : !deficitData ? (
              <div className="text-lg text-slate-700 py-6 text-center">
                Choose your pharmacy above to see which medicines are running low.
              </div>
            ) : (
              <>
                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between text-lg">
                  <span className="text-slate-700">Disease alerts in your area:</span>
                  <span className="text-3xl font-semibold text-slate-900 tabular-nums">
                    {deficitData.activeSurgesCount ?? 0}
                  </span>
                </div>

                {allDeficits.length > 0 ? (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="text-lg font-semibold text-red-900">
                        Please restock these ({filteredDeficits.length} of {allDeficits.length})
                      </div>
                      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Show medicines by how low they are">
                        {[
                          ['ALL', 'Show all'],
                          ['CRITICAL', 'Very low'],
                          ['MODERATE', 'Low'],
                        ].map(([lvl, lvlLabel]) => (
                          <button
                            key={lvl}
                            type="button"
                            onClick={() => setDeficitFilter(lvl)}
                            aria-pressed={deficitFilter === lvl}
                            data-agent-id="inventory.btn.filter-deficit"
                            data-agent-entity-id={lvl.toLowerCase()}
                            data-agent-action="filter-deficits"
                            data-agent-risk="read"
                            data-agent-label={`Filter deficits ${lvl}`}
                            className={`min-h-12 px-5 text-lg font-semibold rounded-xl border-2 transition ${
                              deficitFilter === lvl
                                ? 'bg-blue-700 border-blue-700 text-white'
                                : 'bg-white border-slate-300 text-slate-900 hover:bg-slate-100'
                            }`}
                          >
                            {lvlLabel}
                          </button>
                        ))}
                      </div>
                    </div>
                    {filteredDeficits.map((def, defIdx) => (
                      <div
                        key={def.medicineName}
                        className="p-5 rounded-2xl bg-white border-2 border-red-300 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                      >
                        <div>
                          <div className="flex flex-wrap items-center gap-3">
                            <div className="text-xl font-semibold text-slate-900">{def.medicineName}</div>
                            <span
                              className={`text-base font-semibold px-3 py-1 rounded-lg border ${
                                def.urgency === 'CRITICAL'
                                  ? 'bg-red-50 text-red-900 border-red-300'
                                  : 'bg-amber-50 text-amber-900 border-amber-300'
                              }`}
                            >
                              {def.urgency === 'CRITICAL' ? 'Very low' : 'Running low'}
                            </span>
                          </div>
                          <div className="text-lg text-slate-700 mt-2">
                            You have <span className="text-2xl font-semibold text-slate-900 tabular-nums">{def.currentStock}</span>
                            {' '}· We suggest adding{' '}
                            <span className="text-2xl font-semibold text-emerald-900 tabular-nums">{def.suggestedRestockQuantity}</span>
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={restockingMed === def.medicineName}
                          onClick={() => handleRestockDeficit(def)}
                          data-agent-id="inventory.btn.restock"
                          data-agent-entity-id={`${defIdx}-${toAgentSlug(def.medicineName)}`}
                          data-agent-action="restock-deficit"
                          data-agent-risk="write"
                          data-agent-label={`Restock ${def.medicineName}`}
                          className="min-h-12 px-5 text-lg font-semibold rounded-xl bg-blue-700 hover:bg-blue-800 text-white transition disabled:opacity-50 shrink-0"
                        >
                          {restockingMed === def.medicineName ? 'Restocking...' : 'Restock now'}
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="p-5 rounded-2xl bg-emerald-50 border border-emerald-300 text-emerald-900 text-lg flex items-center gap-3">
                    <CheckCircle2 className="w-6 h-6 text-emerald-900 shrink-0" />
                    <span>You have enough of all the medicines we recommend for current alerts.</span>
                  </div>
                )}

                {deficitData.analysis?.satisfied?.length > 0 && (
                  <div className="space-y-2 pt-4 border-t border-slate-200">
                    <div className="text-lg font-semibold text-emerald-900">
                      You have enough of these ({deficitData.analysis.satisfied.length})
                    </div>
                    {deficitData.analysis.satisfied.map((sat) => (
                      <div
                        key={sat.medicineName}
                        className="px-4 py-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between text-lg"
                      >
                        <span className="text-slate-900">{sat.medicineName}</span>
                        <span className="font-semibold text-emerald-900 tabular-nums">{sat.currentStock} in stock</span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </section>

          {/* Shelf Inventory Table */}
          <section aria-label="Medicines on your shelf" className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="px-6 py-5 border-b border-slate-200">
              <h2 className="text-2xl font-semibold text-slate-900">
                Medicines on your shelf ({inventory.length})
              </h2>
              {selectedPharmacy && (
                <p className="text-base text-slate-700 mt-1">
                  {selectedPharmacy.name} · License {selectedPharmacy.licenseNumber} · Pincode{' '}
                  {selectedPharmacy.pincode}
                </p>
              )}
            </div>

            {loading ? (
              <div className="p-10 text-center text-lg text-slate-700">Loading your medicines...</div>
            ) : inventory.length === 0 ? (
              <div className="p-10 text-center">
                <Package className="w-12 h-12 text-slate-600 mx-auto mb-3" />
                <p className="text-xl font-semibold text-slate-900">No medicines added yet</p>
                <p className="text-lg text-slate-700 mt-1">
                  Press &quot;Add a medicine&quot; above, or restock from the &quot;Running low&quot; list.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-lg">
                  <thead className="bg-slate-100 border-b border-slate-200 text-slate-900 font-semibold">
                    <tr>
                      <th scope="col" className="p-4">Medicine</th>
                      <th scope="col" className="p-4">In stock</th>
                      <th scope="col" className="p-4">Keep at least</th>
                      <th scope="col" className="p-4">Expires</th>
                      <th scope="col" className="p-4">Stock level</th>
                      <th scope="col" className="p-4 text-right">Change</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {inventory.map((item, itemIdx) => {
                      const badge = getStockBadge(item);
                      const itemEntityId = `${itemIdx}-${toAgentSlug(item.medicineName)}`;
                      return (
                        <tr key={item.medicineName}>
                          <td className="p-4 align-top">
                            <div className="font-semibold text-slate-900">{item.medicineName}</div>
                            <div className="text-base text-slate-700">Batch {item.batchNumber || '—'}</div>
                          </td>
                          <td className="p-4 text-3xl font-semibold text-slate-900 tabular-nums">{item.quantity ?? 0}</td>
                          <td className="p-4 text-slate-700 tabular-nums">{item.minimumRequired ?? 20}</td>
                          <td className="p-4 text-slate-700 tabular-nums">{formatExpiry(item.expiryDate)}</td>
                          <td className="p-4">
                            <span
                              className={`inline-flex px-3 py-1 rounded-lg text-base font-semibold border ${badge.className}`}
                            >
                              {badge.label}
                            </span>
                          </td>
                          <td className="p-4 text-right">
                            <div className="inline-flex flex-wrap items-center justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => openEditModal(item)}
                                data-agent-id="inventory.btn.edit"
                                data-agent-entity-id={itemEntityId}
                                data-agent-action="edit-stock"
                                data-agent-risk="write"
                                data-agent-label={`Edit ${item.medicineName}`}
                                className="min-h-12 px-4 text-lg font-semibold rounded-xl bg-white hover:bg-slate-100 border-2 border-slate-300 text-slate-900 inline-flex items-center gap-2 transition"
                                title="Edit Stock"
                              >
                                <Pencil className="w-5 h-5" aria-hidden="true" />
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteItem(item.medicineName)}
                                data-agent-id="inventory.btn.delete"
                                data-agent-entity-id={itemEntityId}
                                data-agent-action="delete-stock"
                                data-agent-risk="write"
                                data-agent-label={`Remove ${item.medicineName}`}
                                className="min-h-12 px-4 text-lg font-semibold rounded-xl bg-white hover:bg-red-50 border-2 border-red-700 text-red-900 inline-flex items-center gap-2 transition"
                                title="Remove Stock"
                              >
                                <Trash2 className="w-5 h-5" aria-hidden="true" />
                                Remove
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
          </section>
        </div>
      </main>

      {/* Add / Edit Stock Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label={editingMedicine ? `Update ${editingMedicine}` : 'Add a medicine'}
            className="max-w-lg w-full max-h-[95vh] overflow-y-auto bg-white border border-slate-200 rounded-2xl p-6 shadow-xl"
          >
            <div className="flex items-center justify-between mb-5 gap-3">
              <h3 className="text-2xl font-semibold text-slate-900">
                {editingMedicine ? `Update ${editingMedicine}` : 'Add a medicine'}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="min-h-12 min-w-12 inline-flex items-center justify-center rounded-xl text-slate-700 hover:bg-slate-100"
                aria-label="Close"
              >
                <X className="w-6 h-6" />
              </button>
            </div>

            <form onSubmit={handleSaveItem} className="space-y-5">
              <div>
                <label htmlFor="inv-medicine-name" className="block text-base font-medium text-slate-900 mb-1">Medicine name</label>
                <input
                  id="inv-medicine-name"
                  type="text"
                  value={form.medicineName}
                  onChange={(e) => setForm((p) => ({ ...p, medicineName: e.target.value }))}
                  disabled={Boolean(editingMedicine)}
                  required
                  placeholder="Paracetamol 650mg"
                  className="w-full min-h-12 px-4 rounded-xl bg-white border-2 border-slate-300 text-lg text-slate-900 placeholder:text-slate-600 disabled:bg-slate-100 focus:outline-none focus:border-blue-700"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="inv-quantity" className="block text-base font-medium text-slate-900 mb-1">How many in stock</label>
                  <input
                    id="inv-quantity"
                    type="number"
                    min="0"
                    value={form.quantity}
                    onChange={(e) => setForm((p) => ({ ...p, quantity: e.target.value }))}
                    required
                    className="w-full min-h-12 px-4 rounded-xl bg-white border-2 border-slate-300 text-lg text-slate-900 focus:outline-none focus:border-blue-700"
                  />
                </div>
                <div>
                  <label htmlFor="inv-min-required" className="block text-base font-medium text-slate-900 mb-1">Keep at least</label>
                  <input
                    id="inv-min-required"
                    type="number"
                    min="0"
                    value={form.minimumRequired}
                    onChange={(e) => setForm((p) => ({ ...p, minimumRequired: e.target.value }))}
                    required
                    className="w-full min-h-12 px-4 rounded-xl bg-white border-2 border-slate-300 text-lg text-slate-900 focus:outline-none focus:border-blue-700"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="inv-batch" className="block text-base font-medium text-slate-900 mb-1">Batch number</label>
                  <input
                    id="inv-batch"
                    type="text"
                    value={form.batchNumber}
                    onChange={(e) => setForm((p) => ({ ...p, batchNumber: e.target.value }))}
                    placeholder="BATCH-2026A"
                    className="w-full min-h-12 px-4 rounded-xl bg-white border-2 border-slate-300 text-lg text-slate-900 placeholder:text-slate-600 focus:outline-none focus:border-blue-700"
                  />
                </div>
                <div>
                  <label htmlFor="inv-expiry" className="block text-base font-medium text-slate-900 mb-1">Expiry date</label>
                  <input
                    id="inv-expiry"
                    type="date"
                    value={form.expiryDate}
                    onChange={(e) => setForm((p) => ({ ...p, expiryDate: e.target.value }))}
                    className="w-full min-h-12 px-4 rounded-xl bg-white border-2 border-slate-300 text-lg text-slate-900 focus:outline-none focus:border-blue-700"
                  />
                </div>
              </div>

              <div className="flex flex-wrap justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="min-h-12 px-5 text-lg font-semibold rounded-xl bg-white hover:bg-slate-100 border-2 border-slate-300 text-slate-900"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  data-agent-id="inventory.modal.submit"
                  data-agent-action="submit-stock-modal"
                  data-agent-risk="write"
                  data-agent-label={editingMedicine ? 'Update Stock' : 'Add Stock'}
                  className="min-h-12 px-5 text-lg font-semibold rounded-xl bg-blue-700 hover:bg-blue-800 text-white disabled:opacity-50"
                >
                  {saving ? 'Saving...' : editingMedicine ? 'Save changes' : 'Add medicine'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
