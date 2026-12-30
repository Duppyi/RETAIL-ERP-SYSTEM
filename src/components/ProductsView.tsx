import React, { useEffect, useState } from 'react';
import { Plus, Download, Upload, Search, Pencil } from 'lucide-react';
import { apiJson } from '../lib/firebase.ts';
import type { CategoryRecord, ProductRecord, AppUser } from '../types/erp.ts';
import { hasPermission } from '../lib/erp-rules.ts';
import {
  EmptyState,
  ErrorBanner,
  Modal,
  StatusText,
  TableSkeleton,
  exportToCsv,
  formatMoney,
  formatQty,
} from './ui.tsx';

export function ProductsView({
  user,
  currency,
  onNotify,
}: {
  user: AppUser;
  currency: string;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}) {
  const canEdit = hasPermission(user.roleName, 'products_prices', 'EDIT');
  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [categories, setCategories] = useState<CategoryRecord[]>([]);
  const [canSeeCost, setCanSeeCost] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ProductRecord | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [importText, setImportText] = useState(
    'code,name,category,unit,costPrice,sellingPrice,reorderLevel\n',
  );
  const [importResult, setImportResult] = useState<{ importedCount: number; errors: Array<{ row: number; code: string; reason: string }> } | null>(null);

  const [form, setForm] = useState({
    code: '',
    name: '',
    categoryId: '',
    unit: 'piece',
    costPrice: '0',
    sellingPrice: '0',
    reorderLevel: '10',
    openingQty: '0',
    status: 'active' as 'active' | 'inactive',
  });
  const [saving, setSaving] = useState(false);

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [pRes, cRes] = await Promise.all([
        apiJson<{ products: ProductRecord[]; canSeeCost: boolean }>('/api/v1/products'),
        apiJson<{ categories: CategoryRecord[] }>('/api/v1/categories'),
      ]);
      setProducts(pRes.products);
      setCanSeeCost(pRes.canSeeCost);
      setCategories(cRes.categories);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load products.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const filtered = products.filter((p) => {
    if (catFilter && String(p.categoryId) !== catFilter) return false;
    if (statusFilter !== 'all' && p.status !== statusFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      if (!`${p.id} ${p.code} ${p.name} ${p.categoryName}`.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const openCreate = () => {
    setEditing(null);
    setForm({
      code: '',
      name: '',
      categoryId: categories[0] ? String(categories[0].id) : '',
      unit: 'piece',
      costPrice: '0',
      sellingPrice: '0',
      reorderLevel: '15',
      openingQty: '0',
      status: 'active',
    });
    setModalOpen(true);
  };

  const openEdit = (p: ProductRecord) => {
    setEditing(p);
    setForm({
      code: p.code,
      name: p.name,
      categoryId: String(p.categoryId),
      unit: p.unit,
      costPrice: p.costPrice !== null ? String(p.costPrice) : '0',
      sellingPrice: String(p.sellingPrice),
      reorderLevel: String(p.reorderLevel),
      openingQty: '0',
      status: p.status,
    });
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        categoryId: Number(form.categoryId),
        name: form.name.trim(),
        unit: form.unit.trim(),
        costPrice: Number(form.costPrice),
        sellingPrice: Number(form.sellingPrice),
        reorderLevel: Number(form.reorderLevel),
      };
      if (editing) {
        await apiJson(`/api/v1/products/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ ...payload, status: form.status }),
        });
        onNotify(`Updated ${editing.code}.`);
      } else {
        await apiJson('/api/v1/products', {
          method: 'POST',
          body: JSON.stringify({
            ...payload,
            code: form.code.trim(),
            openingQty: Number(form.openingQty) || 0,
          }),
        });
        onNotify(`Added product ${form.code.trim().toUpperCase()}.`);
      }
      setModalOpen(false);
      await loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Save failed.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCatName.trim()) return;
    try {
      await apiJson('/api/v1/categories', {
        method: 'POST',
        body: JSON.stringify({ name: newCatName.trim() }),
      });
      setNewCatName('');
      setCatModalOpen(false);
      onNotify('Category added.');
      await loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to add category.', 'error');
    }
  };

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    const lines = importText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length < 2) {
      onNotify('Include a header row and at least one product row.', 'error');
      return;
    }
    const rows = lines.slice(1).map((line) => {
      const [code = '', name = '', category = '', unit = 'piece', costPrice = '0', sellingPrice = '0', reorderLevel = '10'] =
        line.split(',').map((s) => s.trim());
      return {
        code,
        name,
        category,
        unit,
        costPrice: Number(costPrice),
        sellingPrice: Number(sellingPrice),
        reorderLevel: Number(reorderLevel),
      };
    });
    try {
      const res = await apiJson<{ importedCount: number; errors: Array<{ row: number; code: string; reason: string }> }>(
        '/api/v1/products/import',
        { method: 'POST', body: JSON.stringify({ rows }) },
      );
      setImportResult(res);
      onNotify(`Imported ${res.importedCount} product(s).`);
      await loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Import failed.', 'error');
    }
  };

  const handleExport = () => {
    exportToCsv(
      'retail-erp-products.csv',
      ['Code', 'Name', 'Category', 'Unit', ...(canSeeCost ? ['Cost Price'] : []), 'Selling Price', 'On Hand', 'Reorder Level', 'Status'],
      filtered.map((p) => [
        p.code,
        p.name,
        p.categoryName,
        p.unit,
        ...(canSeeCost ? [p.costPrice ?? ''] : []),
        p.sellingPrice,
        p.stockBalance,
        p.reorderLevel,
        p.status,
      ]),
    );
  };

  return (
    <div className="space-y-4">
      <ErrorBanner message={error} onDismiss={() => setError(null)} />

      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search code, barcode, name…"
              aria-label="Search products"
              className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>
          <select
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value)}
            aria-label="Filter by category"
            className="px-3 py-2 text-sm bg-white border border-slate-200 rounded-md text-slate-700"
          >
            <option value="">All categories</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
          <div className="flex items-center gap-0.5 p-0.5 bg-slate-100 rounded-md">
            {(['all', 'active', 'inactive'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                  statusFilter === st ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {st === 'all' ? 'All' : st === 'active' ? 'Active' : 'Inactive'}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" /> Export CSV
          </button>
          {canEdit && (
            <>
              <button
                type="button"
                onClick={() => setCatModalOpen(true)}
                className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md cursor-pointer whitespace-nowrap"
              >
                + Category
              </button>
              <button
                type="button"
                onClick={() => {
                  setImportResult(null);
                  setImportOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md cursor-pointer whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5" /> Import CSV
              </button>
              <button
                type="button"
                onClick={openCreate}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" /> New product
              </button>
            </>
          )}
        </div>
      </div>

      {/* Catalogue Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading ? (
          <TableSkeleton cols={canSeeCost ? 8 : 7} rows={8} />
        ) : filtered.length === 0 ? (
          <EmptyState
            title={products.length === 0 ? 'No products yet' : 'No matching products'}
            description={
              products.length === 0
                ? 'Start by adding categories and products for your business, or import your catalog from CSV.'
                : 'Adjust your search or category filter, or add a new SKU to the catalogue.'
            }
            actionLabel={canEdit ? (categories.length === 0 ? 'Add category' : 'New product') : undefined}
            onAction={canEdit ? () => (categories.length === 0 ? setCatModalOpen(true) : openCreate()) : undefined}
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500 font-medium bg-slate-50/70">
                  <th className="px-4 py-2.5">Code</th>
                  <th className="px-4 py-2.5">Product</th>
                  <th className="px-4 py-2.5">Category</th>
                  {canSeeCost && <th className="px-4 py-2.5 text-right">Cost</th>}
                  <th className="px-4 py-2.5 text-right">Price</th>
                  <th className="px-4 py-2.5 text-right">On hand</th>
                  <th className="px-4 py-2.5 text-right">Reorder</th>
                  <th className="px-4 py-2.5">Status</th>
                  {canEdit && <th className="px-4 py-2.5 text-right">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5 font-mono text-xs text-slate-700 whitespace-nowrap">{p.code}</td>
                    <td className="px-4 py-2.5">
                      <span className="font-medium text-slate-900">{p.name}</span>
                      <span className="text-xs text-slate-500 ml-1.5">· {p.unit}</span>
                    </td>
                    <td className="px-4 py-2.5 text-xs text-slate-600 whitespace-nowrap">{p.categoryName}</td>
                    {canSeeCost && (
                      <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-slate-600">
                        {formatMoney(p.costPrice, currency)}
                      </td>
                    )}
                    <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums font-medium text-slate-900">
                      {formatMoney(p.sellingPrice, currency)}
                    </td>
                    <td
                      className={`px-4 py-2.5 text-right font-mono text-xs tabular-nums font-semibold ${
                        p.lowStock ? 'text-amber-700' : 'text-slate-900'
                      }`}
                    >
                      {formatQty(p.stockBalance)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-slate-500">
                      {formatQty(p.reorderLevel)}
                    </td>
                    <td className="px-4 py-2.5 text-xs">
                      <StatusText status={p.lowStock ? 'low stock' : p.status} />
                    </td>
                    {canEdit && (
                      <td className="px-4 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => openEdit(p)}
                          aria-label={`Edit ${p.name}`}
                          className="inline-flex items-center gap-1 px-2 py-1 text-xs text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" /> Edit
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add / Edit product modal */}
      <Modal
        open={modalOpen}
        title={editing ? `Edit ${editing.code}` : 'New product'}
        subtitle={editing ? 'Price changes are automatically logged in the audit trail.' : 'SKU/barcode codes must be unique.'}
        onClose={() => setModalOpen(false)}
      >
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="block text-xs font-medium text-slate-700">
              Code / Barcode
              <input
                required
                disabled={Boolean(editing)}
                value={form.code}
                onChange={(e) => setForm((f) => ({ ...f, code: e.target.value }))}
                placeholder="SKU-001"
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono disabled:bg-slate-100"
              />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Category
              <select
                required
                value={form.categoryId}
                onChange={(e) => setForm((f) => ({ ...f, categoryId: e.target.value }))}
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                {categories.length === 0 ? (
                  <option value="">Create a category first</option>
                ) : (
                  categories.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))
                )}
              </select>
            </label>
          </div>
          <label className="block text-xs font-medium text-slate-700">
            Product name
            <input
              required
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <label className="block text-xs font-medium text-slate-700">
              Unit
              <input
                required
                value={form.unit}
                onChange={(e) => setForm((f) => ({ ...f, unit: e.target.value }))}
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Cost price
              <input
                required
                type="number"
                step="0.01"
                min="0"
                value={form.costPrice}
                onChange={(e) => setForm((f) => ({ ...f, costPrice: e.target.value }))}
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono tabular-nums"
              />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Selling price
              <input
                required
                type="number"
                step="0.01"
                min="0"
                value={form.sellingPrice}
                onChange={(e) => setForm((f) => ({ ...f, sellingPrice: e.target.value }))}
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono tabular-nums"
              />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Reorder level
              <input
                required
                type="number"
                step="1"
                min="0"
                value={form.reorderLevel}
                onChange={(e) => setForm((f) => ({ ...f, reorderLevel: e.target.value }))}
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono tabular-nums"
              />
            </label>
          </div>
          {!editing ? (
            <label className="block text-xs font-medium text-slate-700 max-w-[180px]">
              Opening stock quantity
              <input
                type="number"
                step="1"
                min="0"
                value={form.openingQty}
                onChange={(e) => setForm((f) => ({ ...f, openingQty: e.target.value }))}
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md font-mono tabular-nums"
              />
            </label>
          ) : (
            <label className="block text-xs font-medium text-slate-700 max-w-[180px]">
              Status
              <select
                value={form.status}
                onChange={(e) => setForm((f) => ({ ...f, status: e.target.value as 'active' | 'inactive' }))}
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white"
              >
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
            </label>
          )}
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || (!editing && categories.length === 0)}
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 cursor-pointer disabled:opacity-60"
            >
              {saving ? 'Saving…' : editing ? 'Save changes' : 'Create product'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Import CSV modal */}
      <Modal
        open={importOpen}
        title="Import products from CSV"
        subtitle="Invalid or duplicate rows are skipped and reported without breaking valid imports."
        onClose={() => setImportOpen(false)}
      >
        <form onSubmit={handleImport} className="space-y-4">
          <textarea
            rows={7}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder="code,name,category,unit,costPrice,sellingPrice,reorderLevel"
            className="w-full p-3 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:border-blue-600"
          />
          {importResult && (
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-md text-xs space-y-1">
              <p className="font-semibold text-slate-900">
                Imported {importResult.importedCount} row(s), skipped {importResult.errors.length}.
              </p>
              {importResult.errors.map((er, i) => (
                <p key={i} className="text-red-700">
                  Row {er.row} ({er.code}): {er.reason}
                </p>
              ))}
            </div>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setImportOpen(false)}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md cursor-pointer"
            >
              Close
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 cursor-pointer"
            >
              Run import
            </button>
          </div>
        </form>
      </Modal>

      {/* Add Category modal */}
      <Modal open={catModalOpen} title="Add category" onClose={() => setCatModalOpen(false)} maxWidth="max-w-sm">
        <form onSubmit={handleAddCategory} className="space-y-4">
          <label className="block text-xs font-medium text-slate-700">
            Category name
            <input
              required
              value={newCatName}
              onChange={(e) => setNewCatName(e.target.value)}
              placeholder="Enter a category name"
              className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
          </label>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setCatModalOpen(false)}
              className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-md cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md cursor-pointer"
            >
              Add category
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
