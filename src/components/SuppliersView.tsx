import React, { useEffect, useState } from 'react';
import { Plus, Search, Pencil } from 'lucide-react';
import { apiJson } from '../lib/firebase.ts';
import { hasPermission } from '../lib/erp-rules.ts';
import type { AppUser, SupplierRecord } from '../types/erp.ts';
import {
  EmptyState,
  ErrorBanner,
  Modal,
  StatusText,
  TableSkeleton,
  formatDate,
  formatDateTime,
  formatMoney,
} from './ui.tsx';

export function SuppliersView({
  user,
  currency,
  onNotify,
}: {
  user: AppUser;
  currency: string;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}) {
  const canEdit = hasPermission(user.roleName, 'suppliers', 'EDIT');
  const [suppliers, setSuppliers] = useState<SupplierRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<SupplierRecord | null>(null);
  const [dupWarning, setDupWarning] = useState<string | null>(null);
  const [historySupplier, setHistorySupplier] = useState<{
    supplier: SupplierRecord;
    orders: Array<{ id: number; poNo: string; orderDate: string; status: string }>;
    grns: Array<{ id: number; grnNo: string; poNo: string; receivedAt: string }>;
  } | null>(null);

  const [form, setForm] = useState({
    name: '',
    contactName: '',
    phone: '',
    email: '',
    address: '',
    leadTimeDays: '5',
    status: 'active' as 'active' | 'inactive',
  });

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiJson<{ suppliers: SupplierRecord[] }>('/api/v1/suppliers');
      setSuppliers(res.suppliers);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load suppliers.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const openCreate = () => {
    setEditing(null);
    setDupWarning(null);
    setForm({ name: '', contactName: '', phone: '', email: '', address: '', leadTimeDays: '5', status: 'active' });
    setModalOpen(true);
  };

  const openEdit = (s: SupplierRecord) => {
    setEditing(s);
    setDupWarning(null);
    setForm({
      name: s.name,
      contactName: s.contactName ?? '',
      phone: s.phone ?? '',
      email: s.email ?? '',
      address: s.address ?? '',
      leadTimeDays: String(s.leadTimeDays),
      status: s.status,
    });
    setModalOpen(true);
  };

  const saveSupplier = async (confirmDuplicate = false) => {
    try {
      const payload = {
        name: form.name.trim(),
        contactName: form.contactName.trim() || null,
        phone: form.phone.trim() || null,
        email: form.email.trim() || null,
        address: form.address.trim() || null,
        leadTimeDays: Number(form.leadTimeDays) || 5,
      };
      if (editing) {
        await apiJson(`/api/v1/suppliers/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ ...payload, status: form.status }),
        });
        onNotify(`Updated supplier ${payload.name}.`);
      } else {
        await apiJson('/api/v1/suppliers', {
          method: 'POST',
          body: JSON.stringify({ ...payload, confirmDuplicate }),
        });
        onNotify(`Added supplier ${payload.name}.`);
      }
      setModalOpen(false);
      await loadData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Save failed.';
      if (msg.toLowerCase().includes('possible duplicate')) {
        setDupWarning(msg);
      } else {
        onNotify(msg, 'error');
      }
    }
  };

  const viewHistory = async (supplier: SupplierRecord) => {
    try {
      const res = await apiJson<{
        orders: Array<{ id: number; poNo: string; orderDate: string; status: string }>;
        grns: Array<{ id: number; grnNo: string; poNo: string; receivedAt: string }>;
      }>(`/api/v1/suppliers/${supplier.id}/history`);
      setHistorySupplier({ supplier, ...res });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load history.', 'error');
    }
  };

  const filtered = suppliers.filter((s) => {
    const q = search.trim().toLowerCase();
    return !q || `${s.id} ${s.name} ${s.contactName ?? ''} ${s.email ?? ''}`.toLowerCase().includes(q);
  });

  return (
    <div className="space-y-4">
      <ErrorBanner message={error} onDismiss={() => setError(null)} />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-xs">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search suppliers…"
            aria-label="Search suppliers"
            className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200 rounded-md"
          />
        </div>
        {canEdit && (
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" /> New supplier
          </button>
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading ? (
          <TableSkeleton cols={7} rows={5} />
        ) : filtered.length === 0 ? (
          <EmptyState title="No suppliers found" description="Add active suppliers to issue purchase orders." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500 font-medium bg-slate-50/70">
                  <th className="px-4 py-2.5">Supplier</th>
                  <th className="px-4 py-2.5">Contact</th>
                  <th className="px-4 py-2.5 text-right">Lead time</th>
                  <th className="px-4 py-2.5 text-right">Orders</th>
                  <th className="px-4 py-2.5 text-right">Received spend</th>
                  <th className="px-4 py-2.5 text-right">OTIF</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5">
                      <p className="font-medium text-slate-900">{s.name}</p>
                      <p className="text-xs text-slate-500">{s.email ?? s.phone ?? '—'}</p>
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-700">{s.contactName ?? '—'}</td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-slate-600">{s.leadTimeDays}d</td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-slate-700">
                      {s.orderCount}
                      {s.openOrderCount > 0 ? <span className="text-amber-700"> ({s.openOrderCount} open)</span> : ''}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-slate-900">
                      {formatMoney(s.totalSpend, currency)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-slate-700">
                      {s.otifPct !== null ? `${s.otifPct}%` : '—'}
                    </td>
                    <td className="px-4 py-2.5 text-xs"><StatusText status={s.status} /></td>
                    <td className="px-4 py-2.5 text-right space-x-2 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => viewHistory(s)}
                        className="text-xs font-medium text-blue-700 hover:text-blue-900 cursor-pointer"
                      >
                        History
                      </button>
                      {canEdit && (
                        <button
                          type="button"
                          onClick={() => openEdit(s)}
                          aria-label={`Edit ${s.name}`}
                          className="inline-flex items-center gap-1 text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" /> Edit
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Modal
        open={modalOpen}
        title={editing ? `Edit ${editing.name}` : 'New supplier'}
        subtitle="Inactive suppliers cannot receive new purchase orders."
        onClose={() => setModalOpen(false)}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void saveSupplier(false);
          }}
          className="space-y-4"
        >
          {dupWarning && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-900 flex items-center justify-between gap-3">
              <span>{dupWarning}</span>
              <button
                type="button"
                onClick={() => void saveSupplier(true)}
                className="px-2.5 py-1 bg-amber-700 text-white rounded text-xs font-medium shrink-0 cursor-pointer"
              >
                Create anyway
              </button>
            </div>
          )}
          <label className="block text-xs font-medium text-slate-700">
            Supplier name
            <input required value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md" />
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-xs font-medium text-slate-700">
              Contact person
              <input value={form.contactName} onChange={(e) => setForm((f) => ({ ...f, contactName: e.target.value }))} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md" />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Phone
              <input value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md" />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Email
              <input type="email" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md" />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Lead time (days)
              <input type="number" min="0" value={form.leadTimeDays} onChange={(e) => setForm((f) => ({ ...f, leadTimeDays: e.target.value }))} className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md" />
            </label>
          </div>
          <label className="block text-xs font-medium text-slate-700">
            Address
            <input value={form.address} onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md" />
          </label>
          {editing && (
            <label className="block text-xs font-medium text-slate-700 max-w-[160px]">
              Status
              <select value={form.status} onChange={(e) => setForm((f) => ({ ...f, status: e.target.value as 'active' | 'inactive' }))} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white">
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
            </label>
          )}
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button type="button" onClick={() => setModalOpen(false)} className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-md cursor-pointer">Cancel</button>
            <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md cursor-pointer">{editing ? 'Save changes' : 'Create supplier'}</button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(historySupplier)}
        title={historySupplier ? `${historySupplier.supplier.name} · History` : 'History'}
        onClose={() => setHistorySupplier(null)}
        maxWidth="max-w-lg"
      >
        {historySupplier && (
          <div className="space-y-4 text-xs">
            <div>
              <h3 className="font-semibold text-slate-900 mb-2">Purchase orders ({historySupplier.orders.length})</h3>
              {historySupplier.orders.length === 0 ? (
                <p className="text-slate-500">No purchase orders issued yet.</p>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-md">
                  {historySupplier.orders.map((o) => (
                    <div key={o.id} className="px-3 py-2 flex items-center justify-between">
                      <span className="font-mono text-slate-900">{o.poNo} · {formatDate(o.orderDate)}</span>
                      <StatusText status={o.status} />
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div>
              <h3 className="font-semibold text-slate-900 mb-2">Goods received notes ({historySupplier.grns.length})</h3>
              {historySupplier.grns.length === 0 ? (
                <p className="text-slate-500">No deliveries received yet.</p>
              ) : (
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-md">
                  {historySupplier.grns.map((g) => (
                    <div key={g.id} className="px-3 py-2 flex items-center justify-between">
                      <span className="font-mono text-slate-900">{g.grnNo} ({g.poNo})</span>
                      <span className="text-slate-500">{formatDateTime(g.receivedAt)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
