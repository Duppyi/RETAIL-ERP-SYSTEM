import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Trash2, Printer, Plus, Minus } from 'lucide-react';
import { apiJson } from '../lib/firebase.ts';
import { calculateSaleTotals, roundMoney } from '../lib/erp-rules.ts';
import type { ErpSettings, ProductRecord, SaleDetailResponse } from '../types/erp.ts';
import {
  ErrorBanner,
  Modal,
  formatDateTime,
  formatMoney,
  formatQty,
  newIdempotencyKey,
} from './ui.tsx';

interface CartLine {
  product: ProductRecord;
  quantity: number;
  discount: number;
}

export function PosView({
  settings,
  onNotify,
}: {
  settings: ErpSettings;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}) {
  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [cartDiscount, setCartDiscount] = useState('0');
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'card' | 'mobile_money' | 'bank_transfer' | 'credit'>('cash');
  const [amountPaid, setAmountPaid] = useState('');
  const [reference, setReference] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [receipt, setReceipt] = useState<{ detail: SaleDetailResponse; changeDue: number } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const idemKeyRef = useRef<string>(newIdempotencyKey('sale'));

  const loadProducts = async () => {
    setLoading(true);
    try {
      const res = await apiJson<{ products: ProductRecord[] }>('/api/v1/products?status=active');
      setProducts(res.products);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load products.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadProducts();
  }, []);

  const filteredProducts = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) => p.code.toLowerCase().includes(q) || p.name.toLowerCase().includes(q) || p.categoryName.toLowerCase().includes(q),
    );
  }, [products, query]);

  const addToCart = (product: ProductRecord) => {
    if (product.stockBalance <= 0 && !settings.allowNegativeStockOverride) {
      onNotify(`${product.name} is out of stock.`, 'error');
      return;
    }
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.product.id === product.id);
      if (idx >= 0) {
        const nextQty = prev[idx].quantity + 1;
        if (nextQty > product.stockBalance && !settings.allowNegativeStockOverride) {
          onNotify(`Only ${formatQty(product.stockBalance)} ${product.unit} available.`, 'error');
          return prev;
        }
        return prev.map((c, i) => (i === idx ? { ...c, quantity: nextQty } : c));
      }
      return [...prev, { product, quantity: 1, discount: 0 }];
    });
  };

  const handleBarcodeEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const q = query.trim().toLowerCase();
    if (!q) return;
    const exact = products.find((p) => p.code.toLowerCase() === q);
    if (exact) {
      addToCart(exact);
      setQuery('');
    } else if (filteredProducts.length === 1) {
      addToCart(filteredProducts[0]);
      setQuery('');
    }
  };

  const updateLineQty = (productId: number, qty: number) => {
    if (qty <= 0) {
      setCart((prev) => prev.filter((c) => c.product.id !== productId));
      return;
    }
    setCart((prev) =>
      prev.map((c) => (c.product.id === productId ? { ...c, quantity: qty } : c)),
    );
  };

  const updateLineDisc = (productId: number, discount: number) => {
    setCart((prev) =>
      prev.map((c) => (c.product.id === productId ? { ...c, discount: Math.max(0, discount) } : c)),
    );
  };

  const totals = useMemo(() => {
    if (cart.length === 0) return null;
    try {
      return calculateSaleTotals(
        cart.map((c) => ({ quantity: c.quantity, unitPrice: c.product.sellingPrice, discount: c.discount })),
        settings.taxRate,
        Number(cartDiscount) || 0,
      );
    } catch {
      return null;
    }
  }, [cart, cartDiscount, settings.taxRate]);

  useEffect(() => {
    if (totals && paymentMethod !== 'cash') {
      setAmountPaid(totals.total.toFixed(2));
    }
  }, [totals?.total, paymentMethod]);

  const effectivePaid = amountPaid === '' ? (totals ? totals.total : 0) : Number(amountPaid);
  const changePreview = totals ? roundMoney(Math.max(0, effectivePaid - totals.total)) : 0;

  const handleCompleteSale = async () => {
    if (!totals || cart.length === 0) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await apiJson<{ sale: { id: number; receiptNo: string }; changeDue: number }>('/api/v1/sales', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: idemKeyRef.current,
          items: cart.map((c) => ({ productId: c.product.id, quantity: c.quantity, discount: c.discount })),
          cartDiscount: Number(cartDiscount) || 0,
          paymentMethod,
          amountPaid: effectivePaid,
          paymentReference: reference.trim() || undefined,
        }),
      });
      const detail = await apiJson<SaleDetailResponse>(`/api/v1/sales/${res.sale.id}`);
      setReceipt({ detail, changeDue: res.changeDue });
      setCart([]);
      setCartDiscount('0');
      setAmountPaid('');
      setReference('');
      idemKeyRef.current = newIdempotencyKey('sale');
      onNotify(`Sale ${res.sale.receiptNo} completed.`);
      await loadProducts();
      searchRef.current?.focus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sale failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <ErrorBanner message={error} onDismiss={() => setError(null)} />

      {/* Table 25 Wireframe layout: Left = Search/Catalog + Line Table | Right = Current Sale Totals & Payment */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-8 space-y-4">
          {/* Search / barcode scanner input */}
          <div className="bg-white border border-slate-200 rounded-lg p-3.5">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleBarcodeEnter}
                placeholder="Scan barcode or search product code/name (press Enter to add)…"
                aria-label="Scan barcode or search product"
                className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>
            {/* Quick-pick product grid */}
            <div className="mt-3 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2 max-h-[260px] overflow-y-auto">
              {loading ? (
                <p className="text-xs text-slate-500 col-span-full py-6 text-center">Loading catalogue…</p>
              ) : filteredProducts.length === 0 ? (
                <p className="text-xs text-slate-500 col-span-full py-6 text-center">No matching products found.</p>
              ) : (
                filteredProducts.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => addToCart(p)}
                    disabled={p.stockBalance <= 0 && !settings.allowNegativeStockOverride}
                    className="text-left p-2.5 border border-slate-200 hover:border-slate-400 hover:bg-slate-50 rounded-md transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed flex flex-col justify-between"
                  >
                    <div>
                      <p className="text-[11px] font-mono text-slate-500">{p.code}</p>
                      <p className="text-xs font-medium text-slate-900 line-clamp-2 mt-0.5 leading-snug">{p.name}</p>
                    </div>
                    <div className="mt-2 flex items-baseline justify-between gap-1">
                      <span className="text-xs font-semibold font-mono tabular-nums text-slate-900">
                        {formatMoney(p.sellingPrice, settings.currency)}
                      </span>
                      <span className={`text-[10px] font-mono tabular-nums ${p.lowStock ? 'text-amber-700' : 'text-slate-500'}`}>
                        {formatQty(p.stockBalance)} left
                      </span>
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>

          {/* Active cart lines */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-900">Cart items ({cart.length})</h2>
              {cart.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCart([])}
                  className="text-xs font-medium text-red-700 hover:text-red-900 cursor-pointer"
                >
                  Clear sale
                </button>
              )}
            </div>
            {cart.length === 0 ? (
              <p className="px-4 py-10 text-center text-sm text-slate-500">
                Scan a barcode or select a product above to start a sale.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-100 text-xs text-slate-500 font-medium">
                      <th className="px-4 py-2">Item</th>
                      <th className="px-3 py-2 text-center">Qty</th>
                      <th className="px-3 py-2 text-right">Price</th>
                      <th className="px-3 py-2 text-right">Discount</th>
                      <th className="px-4 py-2 text-right">Line total</th>
                      <th className="px-3 py-2" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {cart.map((line) => (
                      <tr key={line.product.id}>
                        <td className="px-4 py-2.5">
                          <p className="font-medium text-slate-900 text-xs">{line.product.name}</p>
                          <p className="font-mono text-[11px] text-slate-500">{line.product.code}</p>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="inline-flex items-center border border-slate-200 rounded-md">
                            <button
                              type="button"
                              onClick={() => updateLineQty(line.product.id, line.quantity - 1)}
                              aria-label={`Decrease quantity for ${line.product.name}`}
                              className="px-2 py-1 text-slate-600 hover:bg-slate-100 cursor-pointer"
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                            <input
                              type="number"
                              min="1"
                              value={line.quantity}
                              onChange={(e) => updateLineQty(line.product.id, Number(e.target.value))}
                              aria-label={`Quantity for ${line.product.name}`}
                              className="w-12 text-center text-xs font-mono tabular-nums py-1 focus:outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => updateLineQty(line.product.id, line.quantity + 1)}
                              aria-label={`Increase quantity for ${line.product.name}`}
                              className="px-2 py-1 text-slate-600 hover:bg-slate-100 cursor-pointer"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-xs tabular-nums text-slate-700">
                          {formatMoney(line.product.sellingPrice, settings.currency)}
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={line.discount}
                            onChange={(e) => updateLineDisc(line.product.id, Number(e.target.value))}
                            aria-label={`Line discount for ${line.product.name}`}
                            className="w-20 text-right px-2 py-1 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
                          />
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums font-semibold text-slate-900">
                          {formatMoney(Math.max(0, line.quantity * line.product.sellingPrice - line.discount), settings.currency)}
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => setCart((prev) => prev.filter((c) => c.product.id !== line.product.id))}
                            aria-label={`Remove ${line.product.name}`}
                            className="p-1 text-slate-400 hover:text-red-700 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* Right summary & payment panel */}
        <aside className="lg:col-span-4 bg-white border border-slate-200 rounded-lg p-5 space-y-5 sticky top-20">
          <h2 className="text-sm font-semibold text-slate-900">Current sale</h2>

          <div className="space-y-2.5 text-sm">
            <div className="flex justify-between text-slate-600">
              <span>Subtotal</span>
              <span className="font-mono tabular-nums">{formatMoney(totals?.subtotal ?? 0, settings.currency)}</span>
            </div>
            <div className="flex items-center justify-between gap-3 text-slate-600">
              <span>Order discount</span>
              <input
                type="number"
                min="0"
                step="0.01"
                value={cartDiscount}
                onChange={(e) => setCartDiscount(e.target.value)}
                aria-label="Order discount"
                className="w-24 text-right px-2 py-1 text-xs font-mono tabular-nums border border-slate-200 rounded-md"
              />
            </div>
            <div className="flex justify-between text-slate-600">
              <span>Tax ({(settings.taxRate * 100).toFixed(1)}%)</span>
              <span className="font-mono tabular-nums">{formatMoney(totals?.taxTotal ?? 0, settings.currency)}</span>
            </div>
            <div className="pt-3 border-t border-slate-200 flex justify-between items-baseline">
              <span className="text-base font-semibold text-slate-900">Total</span>
              <span className="text-2xl font-semibold font-mono tabular-nums text-slate-900">
                {formatMoney(totals?.total ?? 0, settings.currency)}
              </span>
            </div>
          </div>

          <div className="space-y-3 pt-3 border-t border-slate-100">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">Payment method</label>
              <div className="grid grid-cols-2 gap-1.5">
                {(['cash', 'card', 'mobile_money', 'bank_transfer'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setPaymentMethod(m)}
                    className={`px-2.5 py-2 text-xs font-medium rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
                      paymentMethod === m
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {m === 'mobile_money' ? 'Mobile money' : m === 'bank_transfer' ? 'Bank transfer' : m.charAt(0).toUpperCase() + m.slice(1)}
                  </button>
                ))}
              </div>
            </div>

            <label className="block text-xs font-medium text-slate-700">
              Amount received
              <input
                type="number"
                min="0"
                step="0.01"
                value={amountPaid}
                placeholder={totals ? totals.total.toFixed(2) : '0.00'}
                onChange={(e) => setAmountPaid(e.target.value)}
                className="mt-1 w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-md"
              />
            </label>

            {paymentMethod !== 'cash' && (
              <label className="block text-xs font-medium text-slate-700">
                Reference (optional)
                <input
                  type="text"
                  value={reference}
                  onChange={(e) => setReference(e.target.value)}
                  placeholder="POS auth / transfer ref"
                  className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
                />
              </label>
            )}

            {paymentMethod === 'cash' && totals && (
              <div className="flex justify-between text-xs text-slate-600 pt-1">
                <span>Change due</span>
                <span className="font-mono font-semibold tabular-nums text-emerald-700">
                  {formatMoney(changePreview, settings.currency)}
                </span>
              </div>
            )}

            <button
              type="button"
              onClick={handleCompleteSale}
              disabled={!totals || cart.length === 0 || submitting}
              className="w-full py-3 px-4 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              {submitting ? 'Posting sale…' : 'Complete sale'}
            </button>
          </div>
        </aside>
      </div>

      {/* Printable Receipt Modal */}
      <Modal
        open={Boolean(receipt)}
        title={receipt ? `Receipt ${receipt.detail.sale.receiptNo}` : 'Receipt'}
        onClose={() => setReceipt(null)}
        maxWidth="max-w-md"
      >
        {receipt && (
          <div className="space-y-4 text-sm">
            <div className="text-center border-b border-slate-200 pb-3">
              <p className="font-semibold text-base text-slate-900">{settings.businessName}</p>
              <p className="text-xs text-slate-500 font-mono mt-0.5">{receipt.detail.sale.receiptNo}</p>
              <p className="text-xs text-slate-500">{formatDateTime(receipt.detail.sale.soldAt)}</p>
              <p className="text-xs text-slate-500">Cashier: {receipt.detail.sale.cashierName}</p>
            </div>
            <div className="divide-y divide-slate-100">
              {receipt.detail.items.map((item) => (
                <div key={item.id} className="py-2 flex justify-between gap-2 text-xs">
                  <div>
                    <p className="font-medium text-slate-900">{item.name}</p>
                    <p className="text-slate-500 font-mono tabular-nums">
                      {formatQty(item.quantity)} × {formatMoney(item.unitPrice, settings.currency)}
                    </p>
                  </div>
                  <p className="font-mono tabular-nums text-slate-900">
                    {formatMoney(item.quantity * item.unitPrice - item.discount, settings.currency)}
                  </p>
                </div>
              ))}
            </div>
            <div className="border-t border-slate-200 pt-3 space-y-1 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-600">Subtotal</span>
                <span className="font-mono tabular-nums">{formatMoney(receipt.detail.sale.subtotal, settings.currency)}</span>
              </div>
              {receipt.detail.sale.discountTotal > 0 && (
                <div className="flex justify-between">
                  <span className="text-slate-600">Discount</span>
                  <span className="font-mono tabular-nums">-{formatMoney(receipt.detail.sale.discountTotal, settings.currency)}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-slate-600">Tax</span>
                <span className="font-mono tabular-nums">{formatMoney(receipt.detail.sale.taxTotal, settings.currency)}</span>
              </div>
              <div className="flex justify-between text-sm font-semibold text-slate-900 pt-1.5 border-t border-slate-100">
                <span>Total</span>
                <span className="font-mono tabular-nums">{formatMoney(receipt.detail.sale.total, settings.currency)}</span>
              </div>
              {receipt.changeDue > 0 && (
                <div className="flex justify-between text-emerald-700 pt-1">
                  <span>Change given</span>
                  <span className="font-mono tabular-nums">{formatMoney(receipt.changeDue, settings.currency)}</span>
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-3 border-t border-slate-200 no-print">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" /> Print receipt
              </button>
              <button
                type="button"
                onClick={() => setReceipt(null)}
                className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 cursor-pointer"
              >
                New sale
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
