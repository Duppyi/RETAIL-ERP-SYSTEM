import React, { useEffect, useState } from 'react';
import { Printer, Search } from 'lucide-react';
import { apiJson } from '../lib/firebase.ts';
import { hasPermission } from '../lib/erp-rules.ts';
import type { AppUser, ErpSettings, GrnRecord, PurchaseOrderRecord } from '../types/erp.ts';
import {
  EmptyState,
  ErrorBanner,
  Modal,
  StatusText,
  TableSkeleton,
  formatDate,
  formatDateTime,
  formatQty,
  newIdempotencyKey,
} from './ui.tsx';

export function ReceivingView({
  user,
  settings,
  onNotify,
}: {
  user: AppUser;
  settings: ErpSettings;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}) {
  const canPostGrn = hasPermission(user.roleName, 'goods_receiving', 'EDIT');
  const [openPos, setOpenPos] = useState<PurchaseOrderRecord[]>([]);
  const [grns, setGrns] = useState<GrnRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedPo, setSelectedPo] = useState<PurchaseOrderRecord | null>(null);
  const [notes, setNotes] = useState('');
  const [lineInputs, setLineInputs] = useState<Record<number, { delivered: string; accepted: string; rejected: string; reason: string }>>({});
  const [posting, setPosting] = useState(false);
  const [printGrn, setPrintGrn] = useState<GrnRecord | null>(null);
  const [search, setSearch] = useState('');

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [poRes, grnRes] = await Promise.all([
        apiJson<{ purchaseOrders: PurchaseOrderRecord[] }>('/api/v1/purchase-orders'),
        apiJson<{ grns: GrnRecord[] }>('/api/v1/grns'),
      ]);
      setOpenPos(poRes.purchaseOrders.filter((p) => p.status === 'approved' || p.status === 'partly_received'));
      setGrns(grnRes.grns);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load receiving records.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const openReceiveModal = (po: PurchaseOrderRecord) => {
    setSelectedPo(po);
    setNotes('');
    const init: Record<number, { delivered: string; accepted: string; rejected: string; reason: string }> = {};
    for (const l of po.items) {
      init[l.id] = {
        delivered: String(l.outstandingQty),
        accepted: String(l.outstandingQty),
        rejected: '0',
        reason: '',
      };
    }
    setLineInputs(init);
  };

  const submitGrn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPo) return;
    setPosting(true);
    try {
      const items = selectedPo.items
        .map((l) => {
          const inp = lineInputs[l.id] ?? { delivered: '0', accepted: '0', rejected: '0', reason: '' };
          return {
            poItemId: l.id,
            deliveredQty: Number(inp.delivered) || 0,
            acceptedQty: Number(inp.accepted) || 0,
            rejectedQty: Number(inp.rejected) || 0,
            reason: inp.reason.trim() || undefined,
          };
        })
        .filter((i) => i.deliveredQty > 0);

      const res = await apiJson<{ grn: { grnNo: string }; poStatus: string }>('/api/v1/grns', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: newIdempotencyKey('grn'),
          poId: selectedPo.id,
          notes: notes.trim() || undefined,
          items,
        }),
      });
      setSelectedPo(null);
      onNotify(`Posted ${res.grn.grnNo}. Order is now ${res.poStatus.replace('_', ' ')}.`);
      await loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to post GRN.', 'error');
    } finally {
      setPosting(false);
    }
  };

  const q = search.trim().toLowerCase();
  const filteredOpenPos = openPos.filter((po) => {
    if (!q) return true;
    const lineText = po.items.map((i) => `${i.productCode} ${i.productName}`).join(' ');
    return `${po.id} ${po.poNo} ${po.supplierName} ${po.status} ${lineText}`.toLowerCase().includes(q);
  });
  const filteredGrns = grns.filter((g) => {
    if (!q) return true;
    const lineText = g.items.map((i) => `${i.productCode} ${i.productName} ${i.reason ?? ''}`).join(' ');
    return `${g.id} ${g.grnNo} ${g.poNo} ${g.supplierName} ${g.receivedByName} ${g.notes ?? ''} ${lineText}`
      .toLowerCase()
      .includes(q);
  });

  return (
    <div className="space-y-6">
      <ErrorBanner message={error} onDismiss={() => setError(null)} />

      <div className="flex flex-wrap items-center justify-end gap-2">
        <div className="relative w-full sm:w-64">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search GRN #, PO #, ID, supplier…"
            aria-label="Search receiving records"
            className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-200 rounded-md"
          />
        </div>
      </div>

      {/* Purchase Orders Awaiting Receipt */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200">
          <h2 className="text-sm font-semibold text-slate-900">Purchase orders awaiting delivery</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Only accepted quantities increase available stock. Rejected items are tracked separately without entering stock.
          </p>
        </div>
        {loading ? (
          <TableSkeleton cols={5} rows={3} />
        ) : filteredOpenPos.length === 0 ? (
          <EmptyState
            title={openPos.length === 0 ? 'No deliveries pending' : 'No matching pending deliveries'}
            description={openPos.length === 0 ? 'Approved purchase orders ready for receiving will appear here.' : 'Clear or adjust your search query.'}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 text-xs text-slate-500 font-medium bg-slate-50/70">
                  <th className="px-5 py-2.5">PO #</th>
                  <th className="px-4 py-2.5">Supplier</th>
                  <th className="px-4 py-2.5">Expected</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5 text-right">Outstanding units</th>
                  {canPostGrn && <th className="px-5 py-2.5 text-right">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredOpenPos.map((po) => {
                  const totalOut = po.items.reduce((s, i) => s + i.outstandingQty, 0);
                  return (
                    <tr key={po.id} className="hover:bg-slate-50">
                      <td className="px-5 py-2.5 font-mono text-xs text-slate-900">{po.poNo}</td>
                      <td className="px-4 py-2.5 text-xs font-medium text-slate-900">{po.supplierName}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-500">{formatDate(po.expectedDate)}</td>
                      <td className="px-4 py-2.5 text-xs"><StatusText status={po.status} /></td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums font-semibold text-amber-700">
                        {formatQty(totalOut)}
                      </td>
                      {canPostGrn && (
                        <td className="px-5 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => openReceiveModal(po)}
                            className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer"
                          >
                            Receive goods
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Posted GRN History */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-slate-900">Posted goods received notes ({filteredGrns.length})</h2>
        {filteredGrns.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-lg">
            <EmptyState
              title={grns.length === 0 ? 'No GRNs posted yet' : 'No matching GRNs'}
              description={grns.length === 0 ? 'Completed goods receiving records will appear here.' : 'Clear or adjust your search query.'}
            />
          </div>
        ) : (
          filteredGrns.map((g) => (
            <div key={g.id} className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-5 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2 text-sm">
                    <span className="font-mono font-semibold text-slate-900">{g.grnNo}</span>
                    <span className="text-slate-300">·</span>
                    <span className="text-xs text-slate-600">Against <span className="font-mono">{g.poNo}</span></span>
                    <span className="text-slate-300">·</span>
                    <span className="text-xs font-medium text-slate-800">{g.supplierName}</span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Received by {g.receivedByName} · {formatDateTime(g.receivedAt)}
                    {g.notes ? ` · ${g.notes}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setPrintGrn(g)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-md cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" /> Print
                </button>
              </div>
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-100 text-slate-500">
                    <th className="px-5 py-2">Product</th>
                    <th className="px-3 py-2 text-right">Delivered</th>
                    <th className="px-3 py-2 text-right">Accepted</th>
                    <th className="px-3 py-2 text-right">Rejected</th>
                    <th className="px-5 py-2">Rejection reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {g.items.map((item) => (
                    <tr key={item.id}>
                      <td className="px-5 py-2 font-medium text-slate-900">{item.productName} <span className="font-mono text-slate-500 ml-1">{item.productCode}</span></td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{formatQty(item.deliveredQty)}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-emerald-700 font-medium">{formatQty(item.acceptedQty)}</td>
                      <td className={`px-3 py-2 text-right font-mono tabular-nums ${item.rejectedQty > 0 ? 'text-red-700 font-semibold' : 'text-slate-500'}`}>
                        {formatQty(item.rejectedQty)}
                      </td>
                      <td className="px-5 py-2 text-slate-600">{item.reason ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))
        )}
      </section>

      {/* Post GRN Modal */}
      <Modal
        open={Boolean(selectedPo)}
        title={selectedPo ? `Receive goods · ${selectedPo.poNo}` : 'Receive goods'}
        subtitle={selectedPo ? `${selectedPo.supplierName} — Accepted + Rejected must equal Delivered.` : undefined}
        onClose={() => setSelectedPo(null)}
        maxWidth="max-w-3xl"
      >
        {selectedPo && (
          <form onSubmit={submitGrn} className="space-y-4">
            <div className="overflow-x-auto border border-slate-200 rounded-md">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-slate-500">
                    <th className="px-3 py-2">Product</th>
                    <th className="px-2 py-2 text-right">Outst.</th>
                    <th className="px-2 py-2 text-right">Delivered</th>
                    <th className="px-2 py-2 text-right">Accepted</th>
                    <th className="px-2 py-2 text-right">Rejected</th>
                    <th className="px-3 py-2">Reason if rejected</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {selectedPo.items.map((l) => {
                    const inp = lineInputs[l.id] ?? { delivered: '0', accepted: '0', rejected: '0', reason: '' };
                    return (
                      <tr key={l.id}>
                        <td className="px-3 py-2 font-medium text-slate-900">{l.productName}</td>
                        <td className="px-2 py-2 text-right font-mono tabular-nums text-amber-700">{formatQty(l.outstandingQty)}</td>
                        <td className="px-2 py-2 text-right">
                          <input
                            type="number"
                            min="0"
                            value={inp.delivered}
                            onChange={(e) => {
                              const d = e.target.value;
                              setLineInputs((prev) => ({
                                ...prev,
                                [l.id]: { ...inp, delivered: d, accepted: String(Math.max(0, Number(d) - Number(inp.rejected))) },
                              }));
                            }}
                            className="w-16 text-right px-1.5 py-1 font-mono border border-slate-300 rounded"
                          />
                        </td>
                        <td className="px-2 py-2 text-right">
                          <input
                            type="number"
                            min="0"
                            value={inp.accepted}
                            onChange={(e) => {
                              const a = e.target.value;
                              setLineInputs((prev) => ({
                                ...prev,
                                [l.id]: { ...inp, accepted: a, rejected: String(Math.max(0, Number(inp.delivered) - Number(a))) },
                              }));
                            }}
                            className="w-16 text-right px-1.5 py-1 font-mono border border-slate-300 rounded"
                          />
                        </td>
                        <td className="px-2 py-2 text-right">
                          <input
                            type="number"
                            min="0"
                            value={inp.rejected}
                            onChange={(e) => setLineInputs((prev) => ({ ...prev, [l.id]: { ...inp, rejected: e.target.value } }))}
                            className="w-16 text-right px-1.5 py-1 font-mono border border-slate-300 rounded"
                          />
                        </td>
                        <td className="px-3 py-2">
                          <input
                            type="text"
                            placeholder="Required if rejected > 0"
                            value={inp.reason}
                            onChange={(e) => setLineInputs((prev) => ({ ...prev, [l.id]: { ...inp, reason: e.target.value } }))}
                            className="w-full px-2 py-1 border border-slate-300 rounded"
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <label className="block text-xs font-medium text-slate-700">
              Delivery notes / courier ref
              <input value={notes} onChange={(e) => setNotes(e.target.value)} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md" />
            </label>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button type="button" onClick={() => setSelectedPo(null)} className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-md cursor-pointer">Cancel</button>
              <button type="submit" disabled={posting} className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md cursor-pointer disabled:opacity-60">
                {posting ? 'Posting GRN…' : 'Post GRN & update stock'}
              </button>
            </div>
          </form>
        )}
      </Modal>

      <Modal open={Boolean(printGrn)} title={printGrn ? `GRN ${printGrn.grnNo}` : 'GRN'} onClose={() => setPrintGrn(null)} maxWidth="max-w-lg">
        {printGrn && (
          <div className="space-y-4 text-xs">
            <div className="flex justify-between border-b border-slate-200 pb-3">
              <div>
                <p className="font-semibold text-sm text-slate-900">{settings.businessName}</p>
                <p className="text-slate-500">{printGrn.supplierName} · PO {printGrn.poNo}</p>
              </div>
              <div className="text-right">
                <p className="font-mono font-semibold text-slate-900">{printGrn.grnNo}</p>
                <p className="text-slate-500">{formatDateTime(printGrn.receivedAt)}</p>
              </div>
            </div>
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-1.5">Product</th>
                  <th className="py-1.5 text-right">Delivered</th>
                  <th className="py-1.5 text-right">Accepted</th>
                  <th className="py-1.5 text-right">Rejected</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {printGrn.items.map((item) => (
                  <tr key={item.id}>
                    <td className="py-1.5">{item.productName}</td>
                    <td className="py-1.5 text-right font-mono tabular-nums">{formatQty(item.deliveredQty)}</td>
                    <td className="py-1.5 text-right font-mono tabular-nums">{formatQty(item.acceptedQty)}</td>
                    <td className="py-1.5 text-right font-mono tabular-nums">{formatQty(item.rejectedQty)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex justify-end gap-2 no-print pt-2">
              <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-200 rounded-md cursor-pointer">
                <Printer className="w-3.5 h-3.5" /> Print GRN
              </button>
              <button type="button" onClick={() => setPrintGrn(null)} className="px-4 py-2 text-white bg-slate-900 rounded-md cursor-pointer">Close</button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
