import React, { useEffect, useState } from 'react';
import { Plus, Check, X, Search } from 'lucide-react';
import { apiJson } from '../lib/firebase.ts';
import { hasPermission } from '../lib/erp-rules.ts';
import type {
  AppUser,
  StockBalanceRow,
  StockCountRecord,
  StockMovementRow,
} from '../types/erp.ts';
import {
  EmptyState,
  ErrorBanner,
  Modal,
  StatusText,
  TableSkeleton,
  formatDateTime,
  formatMoney,
  formatQty,
} from './ui.tsx';

export function InventoryView({
  user,
  currency,
  onNotify,
  onRaisePr,
}: {
  user: AppUser;
  currency: string;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
  onRaisePr: () => void;
}) {
  const canCreateCount = hasPermission(user.roleName, 'stock_counts', 'EDIT');
  const canApproveCount = hasPermission(user.roleName, 'stock_counts', 'APPROVE');
  const canViewCounts = hasPermission(user.roleName, 'stock_counts', 'VIEW');
  const canRaisePr = hasPermission(user.roleName, 'purchase_requests', 'EDIT');

  const [tab, setTab] = useState<'balances' | 'movements' | 'counts'>('balances');
  const [balances, setBalances] = useState<StockBalanceRow[]>([]);
  const [canSeeCost, setCanSeeCost] = useState(false);
  const [movements, setMovements] = useState<StockMovementRow[]>([]);
  const [counts, setCounts] = useState<StockCountRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lowOnly, setLowOnly] = useState(false);
  const [typeFilter, setTypeFilter] = useState('');
  const [search, setSearch] = useState('');

  const [countModalOpen, setCountModalOpen] = useState(false);
  const [countNotes, setCountNotes] = useState('');
  const [countLines, setCountLines] = useState<Array<{ productId: string; countedQty: string; reason: string }>>([
    { productId: '', countedQty: '', reason: '' },
  ]);

  const [rejectCountId, setRejectCountId] = useState<number | null>(null);
  const [rejectCountReason, setRejectCountReason] = useState('');

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [bRes, mRes, cRes] = await Promise.all([
        apiJson<{ balances: StockBalanceRow[]; canSeeCost: boolean }>('/api/v1/inventory/balances'),
        apiJson<{ movements: StockMovementRow[] }>('/api/v1/inventory/movements'),
        canViewCounts ? apiJson<{ counts: StockCountRecord[] }>('/api/v1/inventory/counts') : Promise.resolve({ counts: [] }),
      ]);
      setBalances(bRes.balances);
      setCanSeeCost(bRes.canSeeCost);
      setMovements(mRes.movements);
      setCounts(cRes.counts);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load inventory.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const submitCount = async (e: React.FormEvent) => {
    e.preventDefault();
    const lines = countLines
      .filter((l) => l.productId && l.countedQty !== '')
      .map((l) => ({
        productId: Number(l.productId),
        countedQty: Number(l.countedQty),
        reason: l.reason.trim() || undefined,
      }));
    if (lines.length === 0) {
      onNotify('Add at least one counted product line.', 'error');
      return;
    }
    try {
      await apiJson('/api/v1/inventory/counts', {
        method: 'POST',
        body: JSON.stringify({ notes: countNotes.trim() || undefined, lines }),
      });
      setCountModalOpen(false);
      setCountNotes('');
      setCountLines([{ productId: '', countedQty: '', reason: '' }]);
      onNotify('Stock count submitted for manager approval.');
      await loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to submit stock count.', 'error');
    }
  };

  const decideCount = async (id: number, decision: 'approve' | 'reject', reason?: string) => {
    try {
      await apiJson(`/api/v1/inventory/counts/${id}/decision`, {
        method: 'POST',
        body: JSON.stringify({ decision, reason: reason?.trim() || undefined }),
      });
      onNotify(decision === 'approve' ? 'Stock count approved and adjustments posted.' : 'Stock count rejected.');
      await loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Decision failed.', 'error');
    }
  };

  const submitRejectCount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectCountId) return;
    if (rejectCountReason.trim().length < 3) {
      onNotify('Please enter a rejection reason (at least 3 characters).', 'error');
      return;
    }
    const id = rejectCountId;
    const reason = rejectCountReason.trim();
    setRejectCountId(null);
    setRejectCountReason('');
    await decideCount(id, 'reject', reason);
  };

  const q = search.trim().toLowerCase();
  const visibleBalances = balances.filter((b) => {
    if (lowOnly && !b.lowStock) return false;
    if (!q) return true;
    return `${b.id} ${b.code} ${b.name} ${b.categoryName}`.toLowerCase().includes(q);
  });
  const visibleMovements = movements.filter((m) => {
    if (typeFilter && m.type !== typeFilter) return false;
    if (!q) return true;
    return `${m.id} ${m.productCode} ${m.productName} ${m.type} ${m.sourceType} ${m.reason ?? ''} ${m.actorName}`
      .toLowerCase()
      .includes(q);
  });
  const visibleCounts = counts.filter((c) => {
    if (!q) return true;
    const lineText = c.lines.map((l) => `${l.productCode} ${l.productName} ${l.reason ?? ''}`).join(' ');
    return `${c.id} ${c.countNo} ${c.createdByName} ${c.notes ?? ''} ${c.decisionReason ?? ''} ${c.status} ${lineText}`
      .toLowerCase()
      .includes(q);
  });

  return (
    <div className="space-y-4">
      <ErrorBanner message={error} onDismiss={() => setError(null)} />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
          <button
            type="button"
            onClick={() => setTab('balances')}
            className={`px-3 py-1.5 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
              tab === 'balances' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Stock balances ({balances.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('movements')}
            className={`px-3 py-1.5 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
              tab === 'movements' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Movement ledger
          </button>
          {canViewCounts && (
            <button
              type="button"
              onClick={() => setTab('counts')}
              className={`px-3 py-1.5 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                tab === 'counts' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Stock counts ({counts.filter((c) => c.status === 'submitted').length} pending)
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-56">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                tab === 'balances'
                  ? 'Search code, ID, name…'
                  : tab === 'movements'
                    ? 'Search product, reason, actor…'
                    : 'Search count #, ID, product…'
              }
              aria-label="Search inventory"
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-200 rounded-md"
            />
          </div>
          {tab === 'balances' && (
            <>
              <button
                type="button"
                onClick={() => setLowOnly((v) => !v)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md border cursor-pointer whitespace-nowrap ${
                  lowOnly ? 'bg-amber-50 border-amber-300 text-amber-800' : 'bg-white border-slate-200 text-slate-700'
                }`}
              >
                {lowOnly ? 'Showing low stock' : 'Filter low stock'}
              </button>
              {canRaisePr && (
                <button
                  type="button"
                  onClick={onRaisePr}
                  className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer whitespace-nowrap"
                >
                  Raise purchase request
                </button>
              )}
            </>
          )}
          {tab === 'movements' && (
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              aria-label="Filter movement type"
              className="px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-md"
            >
              <option value="">All movement types</option>
              {['opening', 'receipt', 'sale', 'return', 'adjustment', 'damage', 'loss'].map((t) => (
                <option key={t} value={t}>{t.charAt(0).toUpperCase() + t.slice(1)}</option>
              ))}
            </select>
          )}
          {tab === 'counts' && canCreateCount && (
            <button
              type="button"
              onClick={() => {
                setCountLines([{ productId: balances[0] ? String(balances[0].id) : '', countedQty: '', reason: '' }]);
                setCountModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" /> New stock count
            </button>
          )}
        </div>
      </div>

      {tab === 'balances' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {loading ? (
            <TableSkeleton cols={canSeeCost ? 7 : 6} rows={8} />
          ) : visibleBalances.length === 0 ? (
            <EmptyState title="No products match this view" description="Adjust the low-stock filter to see all SKUs." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-xs text-slate-500 font-medium bg-slate-50/70">
                    <th className="px-4 py-2.5">Code</th>
                    <th className="px-4 py-2.5">Product</th>
                    <th className="px-4 py-2.5">Category</th>
                    <th className="px-4 py-2.5 text-right">Balance</th>
                    <th className="px-4 py-2.5 text-right">Reorder level</th>
                    {canSeeCost && <th className="px-4 py-2.5 text-right">Stock value</th>}
                    <th className="px-4 py-2.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleBalances.map((b) => (
                    <tr key={b.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-700">{b.code}</td>
                      <td className="px-4 py-2.5 font-medium text-slate-900">{b.name}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-600">{b.categoryName}</td>
                      <td className={`px-4 py-2.5 text-right font-mono text-xs tabular-nums font-semibold ${b.lowStock ? 'text-amber-700' : 'text-slate-900'}`}>
                        {formatQty(b.balance)} {b.unit}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-slate-500">
                        {formatQty(b.reorderLevel)}
                      </td>
                      {canSeeCost && (
                        <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-slate-700">
                          {formatMoney(b.stockValue, currency)}
                        </td>
                      )}
                      <td className="px-4 py-2.5 text-xs"><StatusText status={b.lowStock ? 'low stock' : 'in stock'} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'movements' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {loading ? (
            <TableSkeleton cols={6} rows={8} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-xs text-slate-500 font-medium bg-slate-50/70">
                    <th className="px-4 py-2.5">Moved at</th>
                    <th className="px-4 py-2.5">Product</th>
                    <th className="px-4 py-2.5">Type</th>
                    <th className="px-4 py-2.5 text-right">Quantity</th>
                    <th className="px-4 py-2.5">Source / Reason</th>
                    <th className="px-4 py-2.5">Actor</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {visibleMovements.map((m) => (
                    <tr key={m.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 text-xs text-slate-500 whitespace-nowrap">{formatDateTime(m.movedAt)}</td>
                      <td className="px-4 py-2.5 text-xs">
                        <span className="font-medium text-slate-900">{m.productName}</span>
                        <span className="font-mono text-slate-500 ml-1.5">{m.productCode}</span>
                      </td>
                      <td className="px-4 py-2.5 text-xs capitalize text-slate-700">{m.type}</td>
                      <td className={`px-4 py-2.5 text-right font-mono text-xs tabular-nums font-semibold ${m.quantity > 0 ? 'text-emerald-700' : 'text-red-700'}`}>
                        {m.quantity > 0 ? `+${formatQty(m.quantity)}` : formatQty(m.quantity)}
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-600">{m.reason ?? m.sourceType}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-600">{m.actorName}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'counts' && (
        <div className="space-y-4">
          {visibleCounts.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-lg">
              <EmptyState
                title={counts.length === 0 ? 'No stock counts yet' : 'No matching stock counts'}
                description={
                  counts.length === 0
                    ? 'Create a physical count to submit variances for manager approval.'
                    : 'Clear or adjust your search filter.'
                }
              />
            </div>
          ) : (
            visibleCounts.map((c) => (
              <div key={c.id} className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 text-sm">
                      <span className="font-mono font-semibold text-slate-900">{c.countNo}</span>
                      <span className="text-slate-300">·</span>
                      <StatusText status={c.status} />
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Counted by {c.createdByName} · {formatDateTime(c.createdAt)}
                      {c.notes ? ` · ${c.notes}` : ''}
                    </p>
                    {c.decisionReason && (
                      <p className="text-xs text-red-700 mt-1">
                        Decision reason: {c.decisionReason}
                      </p>
                    )}
                  </div>
                  {c.status === 'submitted' && canApproveCount && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setRejectCountId(c.id);
                          setRejectCountReason('');
                        }}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-red-700 border border-red-200 hover:bg-red-50 rounded-md cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" /> Reject
                      </button>
                      <button
                        type="button"
                        onClick={() => decideCount(c.id, 'approve')}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" /> Approve &amp; post
                      </button>
                    </div>
                  )}
                </div>
                <table className="w-full text-xs text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-100 text-slate-500">
                      <th className="px-5 py-2">Product</th>
                      <th className="px-4 py-2 text-right">System</th>
                      <th className="px-4 py-2 text-right">Counted</th>
                      <th className="px-4 py-2 text-right">Variance</th>
                      <th className="px-5 py-2">Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {c.lines.map((l) => (
                      <tr key={l.id}>
                        <td className="px-5 py-2 font-medium text-slate-900">{l.productName} <span className="font-mono text-slate-500 ml-1">{l.productCode}</span></td>
                        <td className="px-4 py-2 text-right font-mono tabular-nums">{formatQty(l.systemQty)}</td>
                        <td className="px-4 py-2 text-right font-mono tabular-nums">{formatQty(l.countedQty)}</td>
                        <td className={`px-4 py-2 text-right font-mono tabular-nums font-semibold ${l.varianceQty !== 0 ? 'text-amber-700' : 'text-slate-500'}`}>
                          {l.varianceQty > 0 ? `+${formatQty(l.varianceQty)}` : formatQty(l.varianceQty)}
                        </td>
                        <td className="px-5 py-2 text-slate-600">{l.reason ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ))
          )}
        </div>
      )}

      <Modal
        open={countModalOpen}
        title="Submit physical stock count"
        subtitle="Variances require a reason and must be approved by a different user (BR-04)."
        onClose={() => setCountModalOpen(false)}
        maxWidth="max-w-2xl"
      >
        <form onSubmit={submitCount} className="space-y-4">
          <div className="space-y-2.5">
            {countLines.map((line, idx) => (
              <div key={idx} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                <select
                  required
                  value={line.productId}
                  onChange={(e) =>
                    setCountLines((prev) => prev.map((l, i) => (i === idx ? { ...l, productId: e.target.value } : l)))
                  }
                  className="sm:col-span-5 px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white"
                >
                  <option value="">Select product…</option>
                  {balances.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.code} — {b.name} (sys: {formatQty(b.balance)})
                    </option>
                  ))}
                </select>
                <input
                  required
                  type="number"
                  min="0"
                  step="1"
                  placeholder="Counted"
                  value={line.countedQty}
                  onChange={(e) =>
                    setCountLines((prev) => prev.map((l, i) => (i === idx ? { ...l, countedQty: e.target.value } : l)))
                  }
                  className="sm:col-span-2 px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-md"
                />
                <input
                  type="text"
                  placeholder="Reason if variance"
                  value={line.reason}
                  onChange={(e) =>
                    setCountLines((prev) => prev.map((l, i) => (i === idx ? { ...l, reason: e.target.value } : l)))
                  }
                  className="sm:col-span-4 px-2.5 py-2 text-xs border border-slate-300 rounded-md"
                />
                <button
                  type="button"
                  onClick={() => setCountLines((prev) => prev.filter((_, i) => i !== idx))}
                  disabled={countLines.length === 1}
                  className="sm:col-span-1 text-xs text-red-700 disabled:opacity-30 cursor-pointer"
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setCountLines((prev) => [...prev, { productId: '', countedQty: '', reason: '' }])}
            className="text-xs font-medium text-blue-700 hover:text-blue-900 cursor-pointer"
          >
            + Add line
          </button>
          <label className="block text-xs font-medium text-slate-700">
            Count notes (optional)
            <input
              type="text"
              value={countNotes}
              onChange={(e) => setCountNotes(e.target.value)}
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
          </label>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setCountModalOpen(false)}
              className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-md cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md cursor-pointer"
            >
              Submit count
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        open={rejectCountId !== null}
        title="Reject stock count"
        subtitle="Provide a reason for rejecting this physical count and requesting a recount."
        onClose={() => setRejectCountId(null)}
        maxWidth="max-w-md"
      >
        <form onSubmit={submitRejectCount} className="space-y-4">
          <label className="block text-xs font-medium text-slate-700">
            Rejection reason
            <textarea
              required
              minLength={3}
              rows={3}
              value={rejectCountReason}
              onChange={(e) => setRejectCountReason(e.target.value)}
              placeholder="Explain what needs to be recounted or verified…"
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
          </label>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setRejectCountId(null)}
              className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-md cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded-md cursor-pointer"
            >
              Reject count
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
