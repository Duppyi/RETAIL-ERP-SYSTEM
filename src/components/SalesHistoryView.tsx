import React, { useEffect, useState } from 'react';
import { Printer, RotateCcw, Search } from 'lucide-react';
import { apiJson } from '../lib/firebase.ts';
import { hasPermission } from '../lib/erp-rules.ts';
import type {
  AppUser,
  CashSessionRecord,
  ErpSettings,
  SaleDetailResponse,
  SaleSummary,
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
  newIdempotencyKey,
} from './ui.tsx';

export function SalesHistoryView({
  user,
  settings,
  onNotify,
}: {
  user: AppUser;
  settings: ErpSettings;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}) {
  const canEditSales = hasPermission(user.roleName, 'sales_returns', 'EDIT');
  const canReviewCash = hasPermission(user.roleName, 'cash_closing', 'APPROVE');

  const [tab, setTab] = useState<'sales' | 'cash'>('sales');
  const [sales, setSales] = useState<SaleSummary[]>([]);
  const [sessions, setSessions] = useState<CashSessionRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  const [selectedSale, setSelectedSale] = useState<SaleDetailResponse | null>(null);
  const [returnOpen, setReturnOpen] = useState(false);
  const [returnReason, setReturnReason] = useState('');
  const [refundMethod, setRefundMethod] = useState<'cash' | 'card' | 'mobile_money' | 'bank_transfer'>('cash');
  const [returnLines, setReturnLines] = useState<Record<number, { qty: string; disposition: 'restock' | 'damaged' | 'supplier_return' }>>({});

  const [openFloat, setOpenFloat] = useState('200');
  const [closingSession, setClosingSession] = useState<CashSessionRecord | null>(null);
  const [countedCash, setCountedCash] = useState('');
  const [varianceReason, setVarianceReason] = useState('');

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [sRes, cRes] = await Promise.all([
        apiJson<{ sales: SaleSummary[] }>('/api/v1/sales'),
        apiJson<{ sessions: CashSessionRecord[] }>('/api/v1/cash-sessions'),
      ]);
      setSales(sRes.sales);
      setSessions(cRes.sessions);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load sales records.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const openReceipt = async (saleId: number, startReturn = false) => {
    try {
      const detail = await apiJson<SaleDetailResponse>(`/api/v1/sales/${saleId}`);
      setSelectedSale(detail);
      if (startReturn) {
        const init: Record<number, { qty: string; disposition: 'restock' | 'damaged' | 'supplier_return' }> = {};
        for (const item of detail.items) {
          init[item.id] = { qty: '0', disposition: 'restock' };
        }
        setReturnLines(init);
        setReturnReason('');
        setReturnOpen(true);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load receipt.', 'error');
    }
  };

  const submitReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSale) return;
    const chosen = Object.entries(returnLines)
      .map(([saleItemId, v]) => ({
        saleItemId: Number(saleItemId),
        quantity: Number(v.qty) || 0,
        disposition: v.disposition,
      }))
      .filter((i) => i.quantity > 0);
    if (chosen.length === 0) {
      onNotify('Enter a return quantity for at least one line item.', 'error');
      return;
    }
    try {
      await apiJson('/api/v1/returns', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: newIdempotencyKey('ret'),
          saleId: selectedSale.sale.id,
          reason: returnReason.trim(),
          refundMethod,
          items: chosen,
        }),
      });
      setReturnOpen(false);
      setSelectedSale(null);
      onNotify('Return processed and stock disposition recorded.');
      await loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Return failed.', 'error');
    }
  };

  const handleOpenSession = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiJson('/api/v1/cash-sessions/open', {
        method: 'POST',
        body: JSON.stringify({ openingFloat: Number(openFloat) || 0 }),
      });
      onNotify('Cash session opened.');
      await loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to open session.', 'error');
    }
  };

  const handleCloseSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!closingSession) return;
    try {
      await apiJson(`/api/v1/cash-sessions/${closingSession.id}/close`, {
        method: 'POST',
        body: JSON.stringify({
          countedCash: Number(countedCash),
          varianceReason: varianceReason.trim() || undefined,
        }),
      });
      setClosingSession(null);
      setCountedCash('');
      setVarianceReason('');
      onNotify('Cash session closed.');
      await loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to close session.', 'error');
    }
  };

  const handleReviewSession = async (id: number) => {
    try {
      await apiJson(`/api/v1/cash-sessions/${id}/review`, { method: 'POST' });
      onNotify('Cash closing marked as reviewed.');
      await loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Review failed.', 'error');
    }
  };

  const filteredSales = sales.filter((s) => {
    const q = search.trim().toLowerCase();
    return !q || `${s.id} ${s.receiptNo} ${s.cashierName}`.toLowerCase().includes(q);
  });

  const myOpenSession = sessions.find((s) => s.status === 'open' && s.userId === user.id);

  return (
    <div className="space-y-4">
      <ErrorBanner message={error} onDismiss={() => setError(null)} />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
          <button
            type="button"
            onClick={() => setTab('sales')}
            className={`px-3 py-1.5 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
              tab === 'sales' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Sales history ({sales.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('cash')}
            className={`px-3 py-1.5 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
              tab === 'cash' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Cash closing ({sessions.length})
          </button>
        </div>

        {tab === 'sales' && (
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search receipt or cashier…"
              aria-label="Search sales"
              className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200 rounded-md"
            />
          </div>
        )}
      </div>

      {tab === 'sales' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {loading ? (
            <TableSkeleton cols={6} rows={6} />
          ) : filteredSales.length === 0 ? (
            <EmptyState title="No sales found" description="Completed POS transactions will appear here." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-xs text-slate-500 font-medium bg-slate-50/70">
                    <th className="px-4 py-2.5">Receipt</th>
                    <th className="px-4 py-2.5">Date</th>
                    <th className="px-4 py-2.5">Cashier</th>
                    <th className="px-4 py-2.5">Payment</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Total</th>
                    <th className="px-4 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredSales.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-900">{s.receiptNo}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-500 whitespace-nowrap">{formatDateTime(s.soldAt)}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-700">{s.cashierName}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-600 capitalize">
                        {s.payments[0]?.method.replace('_', ' ') ?? '—'}
                      </td>
                      <td className="px-4 py-2.5 text-xs"><StatusText status={s.status} /></td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums font-medium text-slate-900">
                        {formatMoney(s.total, settings.currency)}
                      </td>
                      <td className="px-4 py-2.5 text-right space-x-2 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => openReceipt(s.id, false)}
                          className="text-xs font-medium text-blue-700 hover:text-blue-900 cursor-pointer"
                        >
                          Receipt
                        </button>
                        {canEditSales && s.status !== 'returned' && (
                          <button
                            type="button"
                            onClick={() => openReceipt(s.id, true)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-900 cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" /> Return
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
      ) : (
        <div className="space-y-4">
          {!myOpenSession && canEditSales && (
            <form
              onSubmit={handleOpenSession}
              className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-end justify-between gap-4"
            >
              <div>
                <h2 className="text-sm font-semibold text-slate-900">Open daily cash session</h2>
                <p className="text-xs text-slate-500 mt-0.5">Record your opening drawer float to reconcile cash sales at end of shift.</p>
              </div>
              <div className="flex items-end gap-2">
                <label className="text-xs font-medium text-slate-700">
                  Opening float ({settings.currency})
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={openFloat}
                    onChange={(e) => setOpenFloat(e.target.value)}
                    className="mt-1 block w-32 px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md"
                  />
                </label>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer"
                >
                  Open session
                </button>
              </div>
            </form>
          )}

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {sessions.length === 0 ? (
              <EmptyState title="No cash sessions recorded" description="Open a cash session to track daily drawer variance." />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs text-slate-500 font-medium bg-slate-50/70">
                      <th className="px-4 py-2.5">Session</th>
                      <th className="px-4 py-2.5">Cashier</th>
                      <th className="px-4 py-2.5 text-right">Float</th>
                      <th className="px-4 py-2.5 text-right">Expected</th>
                      <th className="px-4 py-2.5 text-right">Counted</th>
                      <th className="px-4 py-2.5 text-right">Variance</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {sessions.map((cs) => (
                      <tr key={cs.id} className="hover:bg-slate-50">
                        <td className="px-4 py-2.5 font-mono text-xs text-slate-900">{cs.sessionNo}</td>
                        <td className="px-4 py-2.5 text-xs text-slate-700">{cs.cashierName}</td>
                        <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums">{formatMoney(cs.openingFloat, settings.currency)}</td>
                        <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums">{formatMoney(cs.expectedCash, settings.currency)}</td>
                        <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums">{formatMoney(cs.countedCash, settings.currency)}</td>
                        <td
                          className={`px-4 py-2.5 text-right font-mono text-xs tabular-nums font-semibold ${
                            cs.variance && Math.abs(cs.variance) > 0.009 ? 'text-amber-700' : 'text-slate-600'
                          }`}
                        >
                          {formatMoney(cs.variance, settings.currency)}
                        </td>
                        <td className="px-4 py-2.5 text-xs"><StatusText status={cs.status} /></td>
                        <td className="px-4 py-2.5 text-right">
                          {cs.status === 'open' && (cs.userId === user.id || canReviewCash) && (
                            <button
                              type="button"
                              onClick={() => {
                                setClosingSession(cs);
                                setCountedCash(String(cs.expectedCash ?? cs.openingFloat));
                                setVarianceReason('');
                              }}
                              className="text-xs font-medium text-blue-700 hover:text-blue-900 cursor-pointer"
                            >
                              Close till
                            </button>
                          )}
                          {cs.status === 'closed' && canReviewCash && (
                            <button
                              type="button"
                              onClick={() => handleReviewSession(cs.id)}
                              className="text-xs font-medium text-emerald-700 hover:text-emerald-900 cursor-pointer"
                            >
                              Mark reviewed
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
        </div>
      )}

      {/* Receipt view modal */}
      <Modal
        open={Boolean(selectedSale) && !returnOpen}
        title={selectedSale ? `Receipt ${selectedSale.sale.receiptNo}` : 'Receipt'}
        onClose={() => setSelectedSale(null)}
        maxWidth="max-w-md"
      >
        {selectedSale && (
          <div className="space-y-4 text-xs">
            <div className="text-center border-b border-slate-200 pb-3">
              <p className="font-semibold text-sm text-slate-900">{settings.businessName}</p>
              <p className="font-mono text-slate-500">{selectedSale.sale.receiptNo} · {formatDateTime(selectedSale.sale.soldAt)}</p>
              <p className="text-slate-500">Cashier: {selectedSale.sale.cashierName}</p>
            </div>
            <div className="divide-y divide-slate-100">
              {selectedSale.items.map((i) => (
                <div key={i.id} className="py-2 flex justify-between gap-2">
                  <div>
                    <p className="font-medium text-slate-900">{i.name}</p>
                    <p className="font-mono text-slate-500">
                      {formatQty(i.quantity)} × {formatMoney(i.unitPrice, settings.currency)}
                      {i.returnedQty > 0 ? ` (${formatQty(i.returnedQty)} returned)` : ''}
                    </p>
                  </div>
                  <p className="font-mono tabular-nums text-slate-900">
                    {formatMoney(i.quantity * i.unitPrice - i.discount, settings.currency)}
                  </p>
                </div>
              ))}
            </div>
            <div className="border-t border-slate-200 pt-2 space-y-1">
              <div className="flex justify-between"><span>Subtotal</span><span className="font-mono tabular-nums">{formatMoney(selectedSale.sale.subtotal, settings.currency)}</span></div>
              <div className="flex justify-between"><span>Tax</span><span className="font-mono tabular-nums">{formatMoney(selectedSale.sale.taxTotal, settings.currency)}</span></div>
              <div className="flex justify-between font-semibold text-sm pt-1 border-t border-slate-100"><span>Total</span><span className="font-mono tabular-nums">{formatMoney(selectedSale.sale.total, settings.currency)}</span></div>
            </div>
            {selectedSale.returns.length > 0 && (
              <div className="border-t border-slate-200 pt-2">
                <p className="font-semibold text-slate-700 mb-1">Returns recorded</p>
                {selectedSale.returns.map((r) => (
                  <p key={r.id} className="text-slate-600">{r.returnNo} — {formatMoney(r.refundTotal, settings.currency)} ({r.reason})</p>
                ))}
              </div>
            )}
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 no-print">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-3 py-2 font-medium text-slate-700 border border-slate-200 rounded-md cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" /> Print
              </button>
              <button
                type="button"
                onClick={() => setSelectedSale(null)}
                className="px-4 py-2 font-medium text-white bg-slate-900 rounded-md cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Process Return Modal */}
      <Modal
        open={Boolean(selectedSale) && returnOpen}
        title={selectedSale ? `Process return · ${selectedSale.sale.receiptNo}` : 'Process return'}
        subtitle="Only items marked Restock return to available inventory."
        onClose={() => {
          setReturnOpen(false);
          setSelectedSale(null);
        }}
        maxWidth="max-w-2xl"
      >
        {selectedSale && (
          <form onSubmit={submitReturn} className="space-y-4">
            <div className="overflow-x-auto border border-slate-200 rounded-md">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                    <th className="px-3 py-2">Product</th>
                    <th className="px-3 py-2 text-right">Returnable</th>
                    <th className="px-3 py-2 text-right">Return qty</th>
                    <th className="px-3 py-2">Disposition</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {selectedSale.items.map((item) => {
                    const max = item.quantity - item.returnedQty;
                    const row = returnLines[item.id] ?? { qty: '0', disposition: 'restock' };
                    return (
                      <tr key={item.id}>
                        <td className="px-3 py-2 font-medium text-slate-900">{item.name}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatQty(max)}</td>
                        <td className="px-3 py-2 text-right">
                          <input
                            type="number"
                            min="0"
                            max={max}
                            step="1"
                            value={row.qty}
                            onChange={(e) =>
                              setReturnLines((prev) => ({ ...prev, [item.id]: { ...row, qty: e.target.value } }))
                            }
                            className="w-20 text-right px-2 py-1 font-mono border border-slate-300 rounded"
                          />
                        </td>
                        <td className="px-3 py-2">
                          <select
                            value={row.disposition}
                            onChange={(e) =>
                              setReturnLines((prev) => ({
                                ...prev,
                                [item.id]: { ...row, disposition: e.target.value as 'restock' | 'damaged' | 'supplier_return' },
                              }))
                            }
                            className="px-2 py-1 border border-slate-300 rounded bg-white"
                          >
                            <option value="restock">Restock (saleable)</option>
                            <option value="damaged">Damaged (exclude)</option>
                            <option value="supplier_return">Supplier return</option>
                          </select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block text-xs font-medium text-slate-700">
                Reason for return
                <input
                  required
                  value={returnReason}
                  onChange={(e) => setReturnReason(e.target.value)}
                  placeholder="e.g. Unopened item returned by customer"
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
                />
              </label>
              <label className="block text-xs font-medium text-slate-700">
                Refund method
                <select
                  value={refundMethod}
                  onChange={(e) => setRefundMethod(e.target.value as 'cash' | 'card' | 'mobile_money' | 'bank_transfer')}
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
                >
                  <option value="cash">Cash</option>
                  <option value="card">Card</option>
                  <option value="mobile_money">Mobile money</option>
                  <option value="bank_transfer">Bank transfer</option>
                </select>
              </label>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => {
                  setReturnOpen(false);
                  setSelectedSale(null);
                }}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md cursor-pointer"
              >
                Post return
              </button>
            </div>
          </form>
        )}
      </Modal>

      {/* Close cash session modal */}
      <Modal
        open={Boolean(closingSession)}
        title={closingSession ? `Close ${closingSession.sessionNo}` : 'Close cash session'}
        onClose={() => setClosingSession(null)}
        maxWidth="max-w-sm"
      >
        {closingSession && (
          <form onSubmit={handleCloseSession} className="space-y-4">
            <p className="text-xs text-slate-600">
              Expected drawer cash (float + cash sales):{' '}
              <span className="font-mono font-semibold text-slate-900">
                {formatMoney(closingSession.expectedCash, settings.currency)}
              </span>
            </p>
            <label className="block text-xs font-medium text-slate-700">
              Counted cash
              <input
                required
                type="number"
                min="0"
                step="0.01"
                value={countedCash}
                onChange={(e) => setCountedCash(e.target.value)}
                className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
              />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Variance reason (required if non-zero)
              <input
                type="text"
                value={varianceReason}
                onChange={(e) => setVarianceReason(e.target.value)}
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setClosingSession(null)}
                className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md cursor-pointer"
              >
                Close session
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
