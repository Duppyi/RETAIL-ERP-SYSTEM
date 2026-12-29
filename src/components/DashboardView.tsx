import React, { useEffect, useState } from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import { ArrowRight } from 'lucide-react';
import { apiJson } from '../lib/firebase.ts';
import type { AppUser, DashboardData, ModuleKey } from '../types/erp.ts';
import { ErrorBanner, StatusText, formatDateTime, formatMoney, formatQty } from './ui.tsx';

export function DashboardView({
  userRole,
  onNavigate,
  onQuickPr,
}: {
  userRole: AppUser['roleName'];
  onNavigate: (mod: ModuleKey) => void;
  onQuickPr: () => void;
}) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    apiJson<DashboardData>('/api/v1/dashboard')
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load dashboard.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  if (error) return <ErrorBanner message={error} />;

  if (loading || !data) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="bg-white border border-slate-200 rounded-lg p-5 h-24 animate-pulse" />
          ))}
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-5 h-72 animate-pulse" />
      </div>
    );
  }

  const { kpis, currency, canSeeProfit } = data;

  return (
    <div className="space-y-6">
      {/* KPI row — single elevation, hairline borders */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <p className="text-xs font-medium text-slate-500">Sales (today)</p>
          <p className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {formatMoney(kpis.todaySales, currency)}
          </p>
          <p className="mt-1 text-xs text-slate-500 tabular-nums">
            {kpis.todayOrders} receipt{kpis.todayOrders === 1 ? '' : 's'} posted
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <p className="text-xs font-medium text-slate-500">
            {canSeeProfit ? 'Gross profit (10d)' : 'Net sales (10d)'}
          </p>
          <p className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {formatMoney(canSeeProfit ? kpis.grossProfit10d : kpis.sales10d, currency)}
          </p>
          <p className="mt-1 text-xs text-slate-500 tabular-nums">
            {canSeeProfit
              ? `On ${formatMoney(kpis.sales10d, currency)} net sales`
              : 'Excluding tax & discounts'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <p className="text-xs font-medium text-slate-500">Low stock alerts</p>
          <p
            className={`mt-2 text-2xl font-semibold font-mono tabular-nums ${
              kpis.lowStockCount > 0 ? 'text-amber-700' : 'text-slate-900'
            }`}
          >
            {kpis.lowStockCount}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {kpis.inventoryValue !== null
              ? `Stock value ${formatMoney(kpis.inventoryValue, currency)}`
              : 'At or below reorder level'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <p className="text-xs font-medium text-slate-500">Pending workflow actions</p>
          <p className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {kpis.pendingPrCount + kpis.pendingCountApprovals + kpis.readyToReceiveCount}
          </p>
          <p className="mt-1 text-xs text-slate-500 tabular-nums">
            {kpis.pendingPrCount} PR · {kpis.readyToReceiveCount} GRN due · {kpis.pendingCountApprovals} count
          </p>
        </div>
      </div>

      {/* Main split: Sales trend + Low Stock replenishment */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5 flex flex-col">
          <div className="flex items-center justify-between gap-4 mb-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Net sales trend (last 10 days)</h2>
              <p className="text-xs text-slate-500">Posted sales excluding tax and discounts</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('reports')}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-900 cursor-pointer whitespace-nowrap"
            >
              Open reports <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="flex-1 min-h-[240px]">
            {data.salesTrend.every((d) => d.netSales === 0) ? (
              <div className="h-[240px] flex items-center justify-center text-sm text-slate-500">
                No sales recorded in the last 10 days.
              </div>
            ) : (
              <ResponsiveContainer width="100%" height={240}>
                <AreaChart data={data.salesTrend} margin={{ top: 6, right: 12, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="salesFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#1d4ed8" stopOpacity={0.14} />
                      <stop offset="95%" stopColor="#1d4ed8" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis
                    dataKey="day"
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    tickFormatter={(v: string) => v.slice(5)}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    axisLine={false}
                    tickLine={false}
                    width={56}
                    tickFormatter={(v: number) => `$${v}`}
                  />
                  <Tooltip
                    contentStyle={{
                      borderRadius: '6px',
                      border: '1px solid #e2e8f0',
                      fontSize: '12px',
                    }}
                    formatter={(value: unknown) => [formatMoney(Number(value), currency), 'Net sales']}
                  />
                  <Area
                    type="monotone"
                    dataKey="netSales"
                    stroke="#1d4ed8"
                    strokeWidth={2}
                    fill="url(#salesFill)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            )}
          </div>
        </section>

        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 flex flex-col">
          <div className="flex items-center justify-between gap-4 mb-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Reorder alerts</h2>
              <p className="text-xs text-slate-500">Items at or below reorder threshold</p>
            </div>
            <button
              type="button"
              onClick={onQuickPr}
              className="text-xs font-medium text-blue-700 hover:text-blue-900 cursor-pointer whitespace-nowrap"
            >
              Raise request
            </button>
          </div>
          {data.lowStockItems.length === 0 ? (
            <div className="flex-1 flex items-center justify-center py-8 text-sm text-slate-500">
              All active products are above reorder levels.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {data.lowStockItems.map((item) => (
                <div key={item.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900 truncate">{item.name}</p>
                    <p className="text-xs text-slate-500 font-mono tabular-nums">
                      {item.code} · Reorder at {formatQty(item.reorderLevel)} {item.unit}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-sm font-semibold text-amber-700 font-mono tabular-nums">
                      {formatQty(item.balance)}
                    </p>
                    <p className="text-[11px] text-slate-500">{item.unit} left</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Bottom split: Recent sales + Recent audit trail */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-6 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Recent sales</h2>
            <button
              type="button"
              onClick={() => onNavigate('sales')}
              className="text-xs font-medium text-blue-700 hover:text-blue-900 cursor-pointer whitespace-nowrap"
            >
              View all
            </button>
          </div>
          <div className="overflow-x-auto">
            {data.recentSales.length === 0 ? (
              <p className="px-5 py-8 text-xs text-slate-500 text-center">
                No sales recorded yet.
              </p>
            ) : (
              <table className="w-full text-sm text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-100 text-xs text-slate-500 font-medium">
                    <th className="px-5 py-2.5">Receipt</th>
                    <th className="px-4 py-2.5">Date</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-5 py-2.5 text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.recentSales.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50">
                      <td className="px-5 py-2.5 font-mono text-xs text-slate-900">{s.receiptNo}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-500">{formatDateTime(s.soldAt)}</td>
                      <td className="px-4 py-2.5 text-xs"><StatusText status={s.status} /></td>
                      <td className="px-5 py-2.5 text-right font-mono tabular-nums text-slate-900">
                        {formatMoney(s.total, currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>

        <section className="lg:col-span-6 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Recent activity</h2>
            <button
              type="button"
              onClick={() => onNavigate('admin')}
              className="text-xs font-medium text-blue-700 hover:text-blue-900 cursor-pointer whitespace-nowrap"
            >
              Audit log
            </button>
          </div>
          {data.recentAudit.length === 0 ? (
            <p className="px-5 py-8 text-xs text-slate-500 text-center">
              {userRole === 'Administrator' || userRole === 'Manager'
                ? 'No activity recorded yet.'
                : 'Audit activity is restricted to Administrator and Manager roles.'}
            </p>
          ) : (
            <div className="divide-y divide-slate-100">
              {data.recentAudit.slice(0, 6).map((evt) => (
                <div key={evt.id} className="px-5 py-2.5">
                  <p className="text-xs text-slate-900 leading-snug">{evt.summary}</p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {evt.actorName} · {formatDateTime(evt.createdAt)}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
