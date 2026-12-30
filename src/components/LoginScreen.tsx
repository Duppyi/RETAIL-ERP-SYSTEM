import React from 'react';
import { ArrowRight, ShieldCheck, Layers, BarChart3, RefreshCw } from 'lucide-react';
import { ErrorBanner } from './ui.tsx';

export function LoginScreen({
  onSignIn,
  signingIn,
  error,
}: {
  onSignIn: () => void;
  signingIn: boolean;
  error: string | null;
}) {
  const workflowSteps = [
    'Low stock alert',
    'Purchase request',
    'Manager approval',
    'Purchase order',
    'Goods received (GRN)',
    'Stock ledger update',
    'POS sale',
    'Live reports',
  ];

  const capabilities = [
    {
      icon: Layers,
      title: 'Eight integrated modules',
      detail: 'Users & roles, products, POS sales, inventory ledger, suppliers, procurement, receiving, and reporting.',
    },
    {
      icon: RefreshCw,
      title: 'Single source of stock truth',
      detail: 'Every sale, return, count adjustment, and accepted GRN posts atomically to an immutable movement ledger.',
    },
    {
      icon: ShieldCheck,
      title: 'Role-based controls & audit',
      detail: 'Enforces five retail roles, separation of duties on approvals, duplicate-post protection, and full audit trails.',
    },
    {
      icon: BarChart3,
      title: 'Operational reporting',
      detail: 'Sales, best sellers, low stock, valuation, purchases, supplier OTIF, and gross profit with CSV and print exports.',
    },
  ];

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Clean 3-zone minimal header */}
      <header className="flex items-center justify-between gap-8 px-6 lg:px-12 py-4 bg-white border-b border-slate-200">
        <span className="text-sm sm:text-base font-bold tracking-tight text-slate-900 min-w-0 leading-tight">
          IS GP-9 End Year Project / Retail ERP
        </span>
        <span className="hidden sm:inline text-xs text-slate-500 whitespace-nowrap shrink-0">
          Sales · Inventory · Procurement
        </span>
        <button
          type="button"
          onClick={onSignIn}
          disabled={signingIn}
          className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-60"
        >
          {signingIn ? 'Signing in…' : 'Sign in'}
        </button>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-6 lg:px-12 py-12 lg:py-20 grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
        {/* Left column: Value & workflow overview */}
        <section className="lg:col-span-7 space-y-8">
          <div className="space-y-4">
            <p className="text-xs font-medium text-blue-700 tracking-wide">
              Retail Operations Platform
            </p>
            <h1 className="text-3xl sm:text-4xl lg:text-[42px] font-semibold tracking-tight text-slate-900 leading-[1.12] [text-wrap:balance]">
              Sales, inventory, and procurement in one connected ledger.
            </h1>
            <p className="text-base text-slate-600 leading-relaxed max-w-xl">
              Built on PostgreSQL with atomic transactions, idempotent checkout and goods receiving, role-based access control, and real-time operational reporting for small and medium-sized retail teams.
            </p>
          </div>

          {/* End-to-end cycle strip */}
          <div className="pt-2">
            <p className="text-xs font-medium text-slate-500 mb-3">Core replenishment workflow</p>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-2 text-xs text-slate-700">
              {workflowSteps.map((step, i) => (
                <span key={step} className="inline-flex items-center gap-2 whitespace-nowrap">
                  {i > 0 && <ArrowRight className="w-3 h-3 text-slate-400 shrink-0" aria-hidden="true" />}
                  <span className="font-medium">{step}</span>
                </span>
              ))}
            </div>
          </div>

          {/* 2x2 hairline capability grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 pt-4 border-t border-slate-200">
            {capabilities.map(({ icon: Icon, title, detail }) => (
              <div key={title} className="space-y-1.5">
                <div className="flex items-center gap-2 text-slate-900">
                  <Icon className="w-4 h-4 text-slate-700 shrink-0" aria-hidden="true" />
                  <h2 className="text-sm font-semibold">{title}</h2>
                </div>
                <p className="text-xs text-slate-600 leading-relaxed">{detail}</p>
              </div>
            ))}
          </div>
        </section>

        {/* Right column: Sign-in panel */}
        <section className="lg:col-span-5">
          <div className="bg-white border border-slate-200 rounded-lg p-8 space-y-6">
            <div className="space-y-1.5">
              <h2 className="text-xl font-semibold text-slate-900">Sign in to your workspace</h2>
              <p className="text-sm text-slate-600">
                Authenticate with your Google account to access POS, stock management, procurement, and reporting.
              </p>
            </div>

            <ErrorBanner message={error} />

            <button
              type="button"
              onClick={onSignIn}
              disabled={signingIn}
              className="w-full flex items-center justify-center gap-3 px-4 py-3 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer disabled:opacity-60"
            >
              <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="#ffffff"
                  d="M21.35 11.1h-9.18v2.73h5.51c-.24 1.27-.96 2.34-2.04 3.06v2.54h3.3c1.93-1.78 3.04-4.4 3.04-7.5 0-.72-.06-1.41-.18-2.08z"
                />
                <path
                  fill="#e2e8f0"
                  d="M12.17 21c2.75 0 5.06-.91 6.75-2.47l-3.3-2.54c-.91.61-2.08.98-3.45.98-2.65 0-4.9-1.79-5.7-4.2H3.06v2.62C4.74 18.73 8.18 21 12.17 21z"
                />
                <path
                  fill="#cbd5e1"
                  d="M6.47 12.77c-.2-.61-.32-1.26-.32-1.93s.12-1.32.32-1.93V6.29H3.06A9.82 9.82 0 0 0 2.17 10.84c0 1.63.39 3.17 1.07 4.55l3.23-2.62z"
                />
                <path
                  fill="#f8fafc"
                  d="M12.17 4.71c1.5 0 2.84.52 3.9 1.52l2.92-2.92C17.22 1.66 14.92.68 12.17.68 8.18.68 4.74 2.95 3.06 6.29l3.41 2.62c.8-2.41 3.05-4.2 5.7-4.2z"
                />
              </svg>
              <span>{signingIn ? 'Opening Google Sign-In…' : 'Continue with Google'}</span>
            </button>

            <div className="pt-5 border-t border-slate-100 space-y-2 text-xs text-slate-500">
              <p className="font-medium text-slate-700">Initial workspace setup</p>
              <p className="leading-relaxed">
                The first authenticated user receives Administrator privileges. The workspace starts empty so you can configure your business name, categories, products, suppliers, and staff roles for any type of retail operation.
              </p>
            </div>
          </div>
        </section>
      </main>

      <footer className="px-6 lg:px-12 py-4 border-t border-slate-200 bg-white text-xs text-slate-500 flex flex-wrap items-center justify-between gap-2">
        <span>IS GP-9 End Year Project / Retail ERP</span>
        <span>Five roles · Atomic PostgreSQL ledger · Audit ready</span>
      </footer>
    </div>
  );
}
