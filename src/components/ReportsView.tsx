import React, { useEffect, useState } from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import { Download, Printer } from 'lucide-react';
import { apiJson } from '../lib/firebase.ts';
import { hasPermission } from '../lib/erp-rules.ts';
import type { AppUser } from '../types/erp.ts';
import {
  EmptyState,
  ErrorBanner,
  TableSkeleton,
  exportToCsv,
  formatMoney,
  formatQty,
} from './ui.tsx';

type ReportKey =
  | 'sales'
  | 'best_sellers'
  | 'stock'
  | 'valuation'
  | 'purchases'
  | 'supplier_performance'
  | 'gross_profit';

const REPORT_DEFS: Array<{ key: ReportKey; label: string; profitOnly?: boolean }> = [
  { key: 'sales', label: 'Sales' },
  { key: 'best_sellers', label: 'Best & slow sellers' },
  { key: 'stock', label: 'Current & low stock' },
  { key: 'valuation', label: 'Stock valuation', profitOnly: true },
  { key: 'purchases', label: 'Purchases' },
  { key: 'supplier_performance', label: 'Supplier OTIF' },
  { key: 'gross_profit', label: 'Gross profit', profitOnly: true },
];

export function ReportsView({ user, currency }: { user: AppUser; currency: string }) {
  const canSeeProfit = hasPermission(user.roleName, 'reports_profit', 'VIEW');
  const availableReports = REPORT_DEFS.filter((r) => !r.profitOnly || canSeeProfit);

  const [reportType, setReportType] = useState<ReportKey>('sales');
  const [from, setFrom] = useState(() => new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10));
  const [to, setTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    apiJson<{ type: string; rows: Array<Record<string, unknown>> }>(
      `/api/v1/reports/${reportType}?from=${from}&to=${to}`,
    )
      .then((res) => {
        if (active) setRows(res.rows);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load report.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [reportType, from, to]);

  const columns = rows.length > 0 ? Object.keys(rows[0]) : [];
  const labelOf = (k: string) =>
    k
      .replace(/([A-Z])/g, ' $1')
      .replace(/^./, (m) => m.toUpperCase());

  const isMoneyCol = (k: string) =>
    /sales|price|value|valuation|spend|cogs|profit|discount|tax|totalCollected/i.test(k);

  const formatCell = (k: string, val: unknown) => {
    if (val === null || val === undefined) return '—';
    if (typeof val === 'number') {
      if (isMoneyCol(k)) return formatMoney(val, currency);
      if (k.toLowerCase().includes('pct')) return `${val.toFixed(1)}%`;
      return formatQty(val);
    }
    return String(val).replace(/_/g, ' ');
  };

  const handleExport = () => {
    exportToCsv(
      `retail-erp-${reportType}-${from}-to-${to}.csv`,
      columns.map(labelOf),
      rows.map((r) => columns.map((c) => (r[c] === null || r[c] === undefined ? '' : String(r[c])))),
    );
  };

  const chartKey =
    reportType === 'sales'
      ? { x: 'day', y: 'netSales' }
      : reportType === 'best_sellers'
        ? { x: 'code', y: 'netQty' }
        : reportType === 'gross_profit'
          ? { x: 'code', y: 'grossProfit' }
          : reportType === 'valuation'
            ? { x: 'code', y: 'costValuation' }
            : reportType === 'purchases'
              ? { x: 'poNo', y: 'orderedValue' }
              : null;

  return (
    <div className="space-y-4">
      <ErrorBanner message={error} onDismiss={() => setError(null)} />

      {/* Report Selector Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 no-print">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-md">
          {availableReports.map((r) => (
            <button
              key={r.key}
              type="button"
              onClick={() => setReportType(r.key)}
              className={`px-3 py-1.5 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                reportType === r.key ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            aria-label="Report start date"
            className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-md"
          />
          <span className="text-xs text-slate-400">to</span>
          <input
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            aria-label="Report end date"
            className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-md"
          />
          <button
            type="button"
            onClick={handleExport}
            disabled={rows.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md cursor-pointer disabled:opacity-40 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" /> CSV
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md cursor-pointer whitespace-nowrap"
          >
            <Printer className="w-3.5 h-3.5" /> Print
          </button>
        </div>
      </div>

      {/* Chart */}
      {!loading && chartKey && rows.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <h2 className="text-xs font-semibold text-slate-700 mb-3">
            {availableReports.find((r) => r.key === reportType)?.label} overview
          </h2>
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={rows.slice(0, 12)} margin={{ top: 6, right: 12, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
              <XAxis dataKey={chartKey.x} tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
              <YAxis tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} width={58} />
              <Tooltip
                contentStyle={{ borderRadius: '6px', border: '1px solid #e2e8f0', fontSize: '12px' }}
              />
              <Bar dataKey={chartKey.y} fill="#0f172a" radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}

      {/* Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading ? (
          <TableSkeleton cols={5} rows={6} />
        ) : rows.length === 0 ? (
          <EmptyState title="No data in selected range" description="Widen the date range or post transactions to populate this report." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs text-slate-500 font-medium bg-slate-50/70">
                  {columns.map((col) => (
                    <th
                      key={col}
                      className={`px-4 py-2.5 whitespace-nowrap ${typeof rows[0]?.[col] === 'number' ? 'text-right' : ''}`}
                    >
                      {labelOf(col)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((r, idx) => (
                  <tr key={idx} className="hover:bg-slate-50">
                    {columns.map((col) => (
                      <td
                        key={col}
                        className={`px-4 py-2.5 text-xs whitespace-nowrap ${
                          typeof r[col] === 'number' ? 'text-right font-mono tabular-nums text-slate-900' : 'text-slate-700'
                        }`}
                      >
                        {formatCell(col, r[col])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
