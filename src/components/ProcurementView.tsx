import React, { useEffect, useState } from 'react';
import { Plus, Check, X, Printer, ArrowRight, Search } from 'lucide-react';
import { apiJson } from '../lib/firebase.ts';
import { hasPermission } from '../lib/erp-rules.ts';
import type {
  AppUser,
  ErpSettings,
  ProductRecord,
  PurchaseOrderRecord,
  PurchaseRequestRecord,
  SupplierRecord,
} from '../types/erp.ts';
import {
  EmptyState,
  ErrorBanner,
  Modal,
  StatusText,
  TableSkeleton,
  formatDate,
  formatDateTime,
  formatMoney,
  formatQty,
} from './ui.tsx';

export function ProcurementView({
  user,
  settings,
  onNotify,
  onGoToReceiving,
}: {
  user: AppUser;
  settings: ErpSettings;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
  onGoToReceiving: () => void;
}) {
  const canEditPr = hasPermission(user.roleName, 'purchase_requests', 'EDIT');
  const canApprovePr = hasPermission(user.roleName, 'purchase_requests', 'APPROVE');
  const canEditPo = hasPermission(user.roleName, 'purchase_orders', 'EDIT');
  const canApprovePo = hasPermission(user.roleName, 'purchase_orders', 'APPROVE');

  const [tab, setTab] = useState<'requests' | 'orders'>('requests');
  const [prs, setPrs] = useState<PurchaseRequestRecord[]>([]);
  const [pos, setPos] = useState<PurchaseOrderRecord[]>([]);
  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [prModal, setPrModal] = useState(false);
  const [prSupplierId, setPrSupplierId] = useState('');
  const [prNotes, setPrNotes] = useState('');
  const [prLines, setPrLines] = useState<Array<{ productId: string; requestedQty: string }>>([
    { productId: '', requestedQty: '20' },
  ]);

  const [poModal, setPoModal] = useState(false);
  const [poPrId, setPoPrId] = useState<number | null>(null);
  const [poSupplierId, setPoSupplierId] = useState('');
  const [poExpectedDate, setPoExpectedDate] = useState('');
  const [poNotes, setPoNotes] = useState('');
  const [poLines, setPoLines] = useState<Array<{ productId: string; orderedQty: string; unitPrice: string }>>([]);

  const [printPo, setPrintPo] = useState<PurchaseOrderRecord | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [rejectPrId, setRejectPrId] = useState<number | null>(null);
  const [rejectPrReason, setRejectPrReason] = useState('');
  const [cancelPoId, setCancelPoId] = useState<number | null>(null);
  const [cancelPoReason, setCancelPoReason] = useState('');

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [prRes, poRes, pRes, sRes] = await Promise.all([
        hasPermission(user.roleName, 'purchase_requests', 'VIEW')
          ? apiJson<{ purchaseRequests: PurchaseRequestRecord[] }>('/api/v1/purchase-requests')
          : Promise.resolve({ purchaseRequests: [] }),
        hasPermission(user.roleName, 'purchase_orders', 'VIEW')
          ? apiJson<{ purchaseOrders: PurchaseOrderRecord[] }>('/api/v1/purchase-orders')
          : Promise.resolve({ purchaseOrders: [] }),
        apiJson<{ products: ProductRecord[] }>('/api/v1/products?status=active'),
        apiJson<{ suppliers: SupplierRecord[] }>('/api/v1/suppliers'),
      ]);
      setPrs(prRes.purchaseRequests);
      setPos(poRes.purchaseOrders);
      setProducts(pRes.products);
      setSuppliers(sRes.suppliers.filter((s) => s.status === 'active'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load procurement data.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const submitPr = async (e: React.FormEvent) => {
    e.preventDefault();
    const items = prLines
      .filter((l) => l.productId && Number(l.requestedQty) > 0)
      .map((l) => ({ productId: Number(l.productId), requestedQty: Number(l.requestedQty) }));
    if (items.length === 0) {
      onNotify('Add at least one item line.', 'error');
      return;
    }
    try {
      await apiJson('/api/v1/purchase-requests', {
        method: 'POST',
        body: JSON.stringify({
          supplierId: prSupplierId ? Number(prSupplierId) : null,
          notes: prNotes.trim() || undefined,
          items,
        }),
      });
      setPrModal(false);
      setPrNotes('');
      setPrSupplierId('');
      setPrLines([{ productId: '', requestedQty: '20' }]);
      onNotify('Purchase request submitted for review.');
      await loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to submit request.', 'error');
    }
  };

  const decidePr = async (id: number, decision: 'approve' | 'reject', reason?: string) => {
    try {
      await apiJson(`/api/v1/purchase-requests/${id}/decision`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          reason: reason?.trim() || undefined,
        }),
      });
      onNotify(decision === 'approve' ? 'Purchase request approved.' : 'Purchase request rejected.');
      await loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Decision failed.', 'error');
    }
  };

  const submitRejectPr = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectPrId) return;
    if (rejectPrReason.trim().length < 3) {
      onNotify('Please enter a rejection reason (at least 3 characters).', 'error');
      return;
    }
    const id = rejectPrId;
    const reason = rejectPrReason.trim();
    setRejectPrId(null);
    setRejectPrReason('');
    await decidePr(id, 'reject', reason);
  };

  const openPoFromPr = (pr: PurchaseRequestRecord) => {
    setPoPrId(pr.id);
    setPoSupplierId(pr.supplierId ? String(pr.supplierId) : suppliers[0] ? String(suppliers[0].id) : '');
    setPoExpectedDate(new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10));
    setPoNotes(pr.notes ?? '');
    setPoLines(
      pr.items.map((i) => ({
        productId: String(i.productId),
        orderedQty: String(i.requestedQty),
        unitPrice: String(i.estimatedUnitPrice || 0),
      })),
    );
    setPoModal(true);
  };

  const openDirectPo = () => {
    setPoPrId(null);
    setPoSupplierId(suppliers[0] ? String(suppliers[0].id) : '');
    setPoExpectedDate(new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10));
    setPoNotes('');
    setPoLines([{ productId: products[0] ? String(products[0].id) : '', orderedQty: '24', unitPrice: String(products[0]?.costPrice ?? 0) }]);
    setPoModal(true);
  };

  const submitPo = async (e: React.FormEvent) => {
    e.preventDefault();
    const items = poLines
      .filter((l) => l.productId && Number(l.orderedQty) > 0)
      .map((l) => ({
        productId: Number(l.productId),
        orderedQty: Number(l.orderedQty),
        unitPrice: Number(l.unitPrice) || 0,
      }));
    if (!poSupplierId || items.length === 0) {
      onNotify('Select an active supplier and at least one item.', 'error');
      return;
    }
    try {
      await apiJson('/api/v1/purchase-orders', {
        method: 'POST',
        body: JSON.stringify({
          supplierId: Number(poSupplierId),
          prId: poPrId,
          expectedDate: poExpectedDate || null,
          notes: poNotes.trim() || undefined,
          items,
        }),
      });
      setPoModal(false);
      setTab('orders');
      onNotify('Draft purchase order created.');
      await loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create purchase order.', 'error');
    }
  };

  const approvePo = async (id: number) => {
    try {
      await apiJson(`/api/v1/purchase-orders/${id}/approve`, { method: 'POST' });
      onNotify('Purchase order approved and ready for goods receiving.');
      await loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Approval failed.', 'error');
    }
  };

  const submitCancelPo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelPoId) return;
    if (cancelPoReason.trim().length < 3) {
      onNotify('Please enter a cancellation reason (at least 3 characters).', 'error');
      return;
    }
    try {
      await apiJson(`/api/v1/purchase-orders/${cancelPoId}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: cancelPoReason.trim() }),
      });
      setCancelPoId(null);
      setCancelPoReason('');
      onNotify('Unreceived purchase order balance cancelled.');
      await loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Cancellation failed.', 'error');
    }
  };

  const q = search.trim().toLowerCase();
  const filteredPrs = prs.filter((pr) => {
    if (statusFilter && pr.status !== statusFilter) return false;
    if (!q) return true;
    const lineText = pr.items.map((i) => `${i.productCode} ${i.productName}`).join(' ');
    return `${pr.id} ${pr.prNo} ${pr.supplierName ?? ''} ${pr.requestedByName} ${pr.notes ?? ''} ${pr.decisionReason ?? ''} ${pr.status} ${lineText}`
      .toLowerCase()
      .includes(q);
  });
  const filteredPos = pos.filter((po) => {
    if (statusFilter && po.status !== statusFilter) return false;
    if (!q) return true;
    const lineText = po.items.map((i) => `${i.productCode} ${i.productName}`).join(' ');
    return `${po.id} ${po.poNo} ${po.supplierName} ${po.createdByName} ${po.notes ?? ''} ${po.cancelReason ?? ''} ${po.status} ${lineText}`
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
            onClick={() => setTab('requests')}
            className={`px-3 py-1.5 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
              tab === 'requests' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Purchase requests ({prs.filter((p) => p.status === 'submitted').length} pending)
          </button>
          <button
            type="button"
            onClick={() => setTab('orders')}
            className={`px-3 py-1.5 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
              tab === 'orders' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Purchase orders ({pos.length})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-56">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tab === 'requests' ? 'Search PR #, ID, product…' : 'Search PO #, ID, supplier…'}
              aria-label="Search procurement records"
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-200 rounded-md"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter by status"
            className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-md text-slate-700"
          >
            <option value="">All statuses</option>
            {tab === 'requests'
              ? ['submitted', 'approved', 'rejected', 'ordered', 'cancelled'].map((s) => (
                  <option key={s} value={s}>{s.charAt(0).toUpperCase() + s.slice(1)}</option>
                ))
              : ['draft', 'approved', 'partly_received', 'completed', 'cancelled'].map((s) => (
                  <option key={s} value={s}>{s.replace('_', ' ').replace(/^./, (m) => m.toUpperCase())}</option>
                ))}
          </select>
          {canEditPr && (
            <button
              type="button"
              onClick={() => {
                setPrLines([{ productId: products[0] ? String(products[0].id) : '', requestedQty: '24' }]);
                setPrModal(true);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" /> New request
            </button>
          )}
          {canEditPo && (
            <button
              type="button"
              onClick={openDirectPo}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" /> New order
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-lg"><TableSkeleton cols={5} rows={6} /></div>
      ) : tab === 'requests' ? (
        <div className="space-y-4">
          {filteredPrs.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-lg">
              <EmptyState
                title={prs.length === 0 ? 'No purchase requests' : 'No matching purchase requests'}
                description={prs.length === 0 ? 'Raise a request when stock approaches reorder levels.' : 'Try clearing or adjusting your search and status filter.'}
              />
            </div>
          ) : (
            filteredPrs.map((pr) => (
              <div key={pr.id} className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 text-sm">
                      <span className="font-mono font-semibold text-slate-900">{pr.prNo}</span>
                      <span className="text-slate-300">·</span>
                      <StatusText status={pr.status} />
                      {pr.supplierName && <span className="text-xs text-slate-500">· {pr.supplierName}</span>}
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Requested by {pr.requestedByName} · {formatDateTime(pr.createdAt)}
                      {pr.notes ? ` · ${pr.notes}` : ''}
                    </p>
                    {pr.decisionReason && (
                      <p className="text-xs text-red-700 mt-1">
                        Decision reason: {pr.decisionReason}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    {pr.status === 'submitted' && canApprovePr && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            setRejectPrId(pr.id);
                            setRejectPrReason('');
                          }}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-red-700 border border-red-200 hover:bg-red-50 rounded-md cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" /> Reject
                        </button>
                        <button
                          type="button"
                          onClick={() => decidePr(pr.id, 'approve')}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" /> Approve
                        </button>
                      </>
                    )}
                    {pr.status === 'approved' && canEditPo && (
                      <button
                        type="button"
                        onClick={() => openPoFromPr(pr)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer"
                      >
                        Create PO <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
                <div className="px-5 py-2.5 divide-y divide-slate-100 text-xs">
                  {pr.items.map((item) => (
                    <div key={item.id} className="py-1.5 flex items-center justify-between gap-2">
                      <span className="text-slate-900 font-medium">
                        {item.productName} <span className="font-mono text-slate-500 ml-1">{item.productCode}</span>
                      </span>
                      <span className="font-mono tabular-nums text-slate-700">
                        {formatQty(item.requestedQty)} {item.unit}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {filteredPos.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-lg">
              <EmptyState
                title={pos.length === 0 ? 'No purchase orders' : 'No matching purchase orders'}
                description={pos.length === 0 ? 'Create a purchase order from an approved request or directly for an active supplier.' : 'Try clearing or adjusting your search and status filter.'}
              />
            </div>
          ) : (
            filteredPos.map((po) => (
              <div key={po.id} className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 text-sm">
                      <span className="font-mono font-semibold text-slate-900">{po.poNo}</span>
                      <span className="text-slate-300">·</span>
                      <StatusText status={po.status} />
                      <span className="text-slate-300">·</span>
                      <span className="text-xs text-slate-700 font-medium">{po.supplierName}</span>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                      Ordered {formatDate(po.orderDate)}
                      {po.expectedDate ? ` · Expected ${formatDate(po.expectedDate)}` : ''}
                      {` · Total ${formatMoney(po.totalAmount, settings.currency)}`}
                      {` · By ${po.createdByName}`}
                    </p>
                    {po.cancelReason && (
                      <p className="text-xs text-red-700 mt-1">
                        Cancellation reason: {po.cancelReason}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setPrintPo(po)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 hover:bg-slate-50 rounded-md cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5" /> Print
                    </button>
                    {po.status === 'draft' && canApprovePo && (
                      <button
                        type="button"
                        onClick={() => approvePo(po.id)}
                        className="px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md cursor-pointer"
                      >
                        Approve order
                      </button>
                    )}
                    {(po.status === 'approved' || po.status === 'partly_received') && (
                      <button
                        type="button"
                        onClick={onGoToReceiving}
                        className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer"
                      >
                        Receive goods
                      </button>
                    )}
                    {['draft', 'approved', 'partly_received'].includes(po.status) && canApprovePo && (
                      <button
                        type="button"
                        onClick={() => {
                          setCancelPoId(po.id);
                          setCancelPoReason('');
                        }}
                        className="px-2.5 py-1.5 text-xs font-medium text-red-700 border border-red-200 hover:bg-red-50 rounded-md cursor-pointer"
                      >
                        Cancel remaining
                      </button>
                    )}
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-100 text-slate-500">
                        <th className="px-5 py-2">Product</th>
                        <th className="px-3 py-2 text-right">Ordered</th>
                        <th className="px-3 py-2 text-right">Accepted</th>
                        <th className="px-3 py-2 text-right">Cancelled</th>
                        <th className="px-3 py-2 text-right">Outstanding</th>
                        <th className="px-5 py-2 text-right">Unit price</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {po.items.map((l) => (
                        <tr key={l.id}>
                          <td className="px-5 py-2 font-medium text-slate-900">
                            {l.productName} <span className="font-mono text-slate-500 ml-1">{l.productCode}</span>
                          </td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums">{formatQty(l.orderedQty)}</td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-emerald-700">{formatQty(l.acceptedQty)}</td>
                          <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-500">{formatQty(l.cancelledQty)}</td>
                          <td className={`px-3 py-2 text-right font-mono tabular-nums font-semibold ${l.outstandingQty > 0 ? 'text-amber-700' : 'text-slate-500'}`}>
                            {formatQty(l.outstandingQty)}
                          </td>
                          <td className="px-5 py-2 text-right font-mono tabular-nums">{formatMoney(l.unitPrice, settings.currency)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* New PR Modal */}
      <Modal
        open={prModal}
        title="New purchase request"
        subtitle="A different authorized user must approve your request (BR-04 separation of duties)."
        onClose={() => setPrModal(false)}
        maxWidth="max-w-xl"
      >
        <form onSubmit={submitPr} className="space-y-4">
          <label className="block text-xs font-medium text-slate-700">
            Preferred supplier (optional)
            <select value={prSupplierId} onChange={(e) => setPrSupplierId(e.target.value)} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white">
              <option value="">No preference</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </label>
          <div className="space-y-2">
            {prLines.map((line, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                <select
                  required
                  value={line.productId}
                  onChange={(e) => setPrLines((p) => p.map((l, i) => (i === idx ? { ...l, productId: e.target.value } : l)))}
                  className="col-span-7 px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white"
                >
                  <option value="">Select product…</option>
                  {products.map((prod) => (
                    <option key={prod.id} value={prod.id}>
                      {prod.code} — {prod.name} ({formatQty(prod.stockBalance)} left)
                    </option>
                  ))}
                </select>
                <input
                  required
                  type="number"
                  min="1"
                  value={line.requestedQty}
                  onChange={(e) => setPrLines((p) => p.map((l, i) => (i === idx ? { ...l, requestedQty: e.target.value } : l)))}
                  className="col-span-3 px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-md"
                />
                <button
                  type="button"
                  disabled={prLines.length === 1}
                  onClick={() => setPrLines((p) => p.filter((_, i) => i !== idx))}
                  className="col-span-2 text-xs text-red-700 disabled:opacity-30 cursor-pointer"
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
          <button type="button" onClick={() => setPrLines((p) => [...p, { productId: '', requestedQty: '20' }])} className="text-xs font-medium text-blue-700 cursor-pointer">
            + Add item
          </button>
          <label className="block text-xs font-medium text-slate-700">
            Notes
            <input value={prNotes} onChange={(e) => setPrNotes(e.target.value)} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md" />
          </label>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button type="button" onClick={() => setPrModal(false)} className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-md cursor-pointer">Cancel</button>
            <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md cursor-pointer">Submit request</button>
          </div>
        </form>
      </Modal>

      {/* New PO Modal */}
      <Modal
        open={poModal}
        title={poPrId ? 'Create PO from approved request' : 'New purchase order'}
        onClose={() => setPoModal(false)}
        maxWidth="max-w-2xl"
      >
        <form onSubmit={submitPo} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-xs font-medium text-slate-700">
              Active supplier
              <select required value={poSupplierId} onChange={(e) => setPoSupplierId(e.target.value)} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white">
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Expected delivery date
              <input type="date" value={poExpectedDate} onChange={(e) => setPoExpectedDate(e.target.value)} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md" />
            </label>
          </div>
          <div className="space-y-2">
            {poLines.map((line, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                <select
                  required
                  value={line.productId}
                  onChange={(e) => {
                    const p = products.find((prod) => String(prod.id) === e.target.value);
                    setPoLines((prev) =>
                      prev.map((l, i) => (i === idx ? { ...l, productId: e.target.value, unitPrice: String(p?.costPrice ?? l.unitPrice) } : l)),
                    );
                  }}
                  className="col-span-6 px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white"
                >
                  <option value="">Select product…</option>
                  {products.map((prod) => (
                    <option key={prod.id} value={prod.id}>{prod.code} — {prod.name}</option>
                  ))}
                </select>
                <input
                  required
                  type="number"
                  min="1"
                  placeholder="Qty"
                  value={line.orderedQty}
                  onChange={(e) => setPoLines((prev) => prev.map((l, i) => (i === idx ? { ...l, orderedQty: e.target.value } : l)))}
                  className="col-span-2 px-2 py-2 text-xs font-mono border border-slate-300 rounded-md"
                />
                <input
                  required
                  type="number"
                  min="0"
                  step="0.01"
                  placeholder="Unit cost"
                  value={line.unitPrice}
                  onChange={(e) => setPoLines((prev) => prev.map((l, i) => (i === idx ? { ...l, unitPrice: e.target.value } : l)))}
                  className="col-span-2 px-2 py-2 text-xs font-mono border border-slate-300 rounded-md"
                />
                <button type="button" disabled={poLines.length === 1} onClick={() => setPoLines((p) => p.filter((_, i) => i !== idx))} className="col-span-2 text-xs text-red-700 disabled:opacity-30 cursor-pointer">
                  Remove
                </button>
              </div>
            ))}
          </div>
          <button type="button" onClick={() => setPoLines((p) => [...p, { productId: '', orderedQty: '24', unitPrice: '0' }])} className="text-xs font-medium text-blue-700 cursor-pointer">
            + Add line
          </button>
          <label className="block text-xs font-medium text-slate-700">
            Notes
            <input value={poNotes} onChange={(e) => setPoNotes(e.target.value)} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md" />
          </label>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button type="button" onClick={() => setPoModal(false)} className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-md cursor-pointer">Cancel</button>
            <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md cursor-pointer">Save draft PO</button>
          </div>
        </form>
      </Modal>

      {/* Print PO Modal */}
      <Modal open={Boolean(printPo)} title={printPo ? `Purchase Order ${printPo.poNo}` : 'Purchase Order'} onClose={() => setPrintPo(null)} maxWidth="max-w-lg">
        {printPo && (
          <div className="space-y-4 text-xs">
            <div className="flex justify-between border-b border-slate-200 pb-3">
              <div>
                <p className="font-semibold text-sm text-slate-900">{settings.businessName}</p>
                <p className="text-slate-500">Supplier: {printPo.supplierName}</p>
              </div>
              <div className="text-right">
                <p className="font-mono font-semibold text-slate-900">{printPo.poNo}</p>
                <p className="text-slate-500">{formatDate(printPo.orderDate)}</p>
              </div>
            </div>
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-1.5">Item</th>
                  <th className="py-1.5 text-right">Qty</th>
                  <th className="py-1.5 text-right">Unit price</th>
                  <th className="py-1.5 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {printPo.items.map((l) => (
                  <tr key={l.id}>
                    <td className="py-1.5">{l.productName}</td>
                    <td className="py-1.5 text-right font-mono tabular-nums">{formatQty(l.orderedQty)}</td>
                    <td className="py-1.5 text-right font-mono tabular-nums">{formatMoney(l.unitPrice, settings.currency)}</td>
                    <td className="py-1.5 text-right font-mono tabular-nums">{formatMoney(l.lineTotal, settings.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex justify-between font-semibold text-sm border-t border-slate-200 pt-2">
              <span>Total</span>
              <span className="font-mono tabular-nums">{formatMoney(printPo.totalAmount, settings.currency)}</span>
            </div>
            <div className="flex justify-end gap-2 no-print pt-2">
              <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-200 rounded-md cursor-pointer">
                <Printer className="w-3.5 h-3.5" /> Print PO
              </button>
              <button type="button" onClick={() => setPrintPo(null)} className="px-4 py-2 text-white bg-slate-900 rounded-md cursor-pointer">Close</button>
            </div>
          </div>
        )}
      </Modal>

      {/* Reject PR Modal */}
      <Modal
        open={rejectPrId !== null}
        title="Reject purchase request"
        subtitle="Record the reason for rejecting this request in the audit trail (Figure 1, BR-04)."
        onClose={() => setRejectPrId(null)}
        maxWidth="max-w-md"
      >
        <form onSubmit={submitRejectPr} className="space-y-4">
          <label className="block text-xs font-medium text-slate-700">
            Rejection reason
            <textarea
              required
              minLength={3}
              rows={3}
              value={rejectPrReason}
              onChange={(e) => setRejectPrReason(e.target.value)}
              placeholder="Explain why this purchase request is rejected…"
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
          </label>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button type="button" onClick={() => setRejectPrId(null)} className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-md cursor-pointer">Cancel</button>
            <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded-md cursor-pointer">Reject request</button>
          </div>
        </form>
      </Modal>

      {/* Cancel Remaining PO Modal */}
      <Modal
        open={cancelPoId !== null}
        title="Cancel unreceived PO balance"
        subtitle="Already accepted quantities and posted GRNs are preserved (FR-PRO-004)."
        onClose={() => setCancelPoId(null)}
        maxWidth="max-w-md"
      >
        <form onSubmit={submitCancelPo} className="space-y-4">
          <label className="block text-xs font-medium text-slate-700">
            Cancellation reason
            <textarea
              required
              minLength={3}
              rows={3}
              value={cancelPoReason}
              onChange={(e) => setCancelPoReason(e.target.value)}
              placeholder="Explain why remaining units are being cancelled…"
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
          </label>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button type="button" onClick={() => setCancelPoId(null)} className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-md cursor-pointer">Back</button>
            <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-red-700 hover:bg-red-800 rounded-md cursor-pointer">Cancel remaining</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
