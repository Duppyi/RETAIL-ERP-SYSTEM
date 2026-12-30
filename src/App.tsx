import React, { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User as FirebaseUser } from 'firebase/auth';
import {
  LayoutDashboard,
  ShoppingCart,
  Receipt,
  Package,
  Boxes,
  Truck,
  ClipboardList,
  PackageCheck,
  BarChart3,
  Settings,
  LogOut,
  Menu,
  X,
  Search,
} from 'lucide-react';
import { apiJson, auth, logOut, signInWithGoogle } from './lib/firebase.ts';
import { hasPermission } from './lib/erp-rules.ts';
import type { AppUser, ErpSettings, ModuleKey, SearchResultItem } from './types/erp.ts';
import { LoginScreen } from './components/LoginScreen.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { PosView } from './components/PosView.tsx';
import { SalesHistoryView } from './components/SalesHistoryView.tsx';
import { ProductsView } from './components/ProductsView.tsx';
import { InventoryView } from './components/InventoryView.tsx';
import { SuppliersView } from './components/SuppliersView.tsx';
import { ProcurementView } from './components/ProcurementView.tsx';
import { ReceivingView } from './components/ReceivingView.tsx';
import { ReportsView } from './components/ReportsView.tsx';
import { AdminView } from './components/AdminView.tsx';
import { ErrorBanner, ToastNotice } from './components/ui.tsx';

const DEFAULT_SETTINGS: ErpSettings = {
  businessName: 'My Retail Store',
  currency: 'USD',
  taxRate: 0.15,
  maxCashierDiscountPct: 10,
  poDualApprovalThreshold: 5000,
  returnWindowDays: 30,
  allowCreditSales: false,
  allowNegativeStockOverride: false,
};

const NAV_ITEMS: Array<{
  key: ModuleKey;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  visibleFor: (role: AppUser['roleName']) => boolean;
}> = [
  { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, visibleFor: () => true },
  { key: 'pos', label: 'POS Checkout', icon: ShoppingCart, visibleFor: (r) => hasPermission(r, 'sales_returns', 'EDIT') },
  { key: 'sales', label: 'Sales & Cash', icon: Receipt, visibleFor: (r) => hasPermission(r, 'sales_returns', 'VIEW') },
  { key: 'products', label: 'Products', icon: Package, visibleFor: (r) => hasPermission(r, 'products_prices', 'VIEW') },
  { key: 'inventory', label: 'Inventory', icon: Boxes, visibleFor: () => true },
  { key: 'suppliers', label: 'Suppliers', icon: Truck, visibleFor: (r) => hasPermission(r, 'suppliers', 'VIEW') },
  { key: 'procurement', label: 'Procurement', icon: ClipboardList, visibleFor: (r) => hasPermission(r, 'purchase_requests', 'VIEW') || hasPermission(r, 'purchase_orders', 'VIEW') },
  { key: 'receiving', label: 'Goods Receiving', icon: PackageCheck, visibleFor: (r) => hasPermission(r, 'goods_receiving', 'VIEW') },
  { key: 'reports', label: 'Reports', icon: BarChart3, visibleFor: () => true },
  { key: 'admin', label: 'Administration', icon: Settings, visibleFor: (r) => hasPermission(r, 'users_roles', 'VIEW') || hasPermission(r, 'audit_log', 'VIEW') || hasPermission(r, 'settings', 'VIEW') },
];

export default function App() {
  const [fbUser, setFbUser] = useState<FirebaseUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [appUser, setAppUser] = useState<AppUser | null>(null);
  const [settings, setSettings] = useState<ErpSettings>(DEFAULT_SETTINGS);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  const [activeModule, setActiveModule] = useState<ModuleKey>('dashboard');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [toast, setToast] = useState<{ message: string; tone: 'success' | 'error' } | null>(null);

  const [globalQuery, setGlobalQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResultItem[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchLoading, setSearchLoading] = useState(false);
  const searchBoxRef = useRef<HTMLDivElement>(null);

  const notify = (message: string, tone: 'success' | 'error' = 'success') => {
    setToast({ message, tone });
    window.setTimeout(() => {
      setToast((curr) => (curr?.message === message ? null : curr));
    }, 4500);
  };

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setFbUser(u);
      setAuthReady(true);
      if (!u) {
        setAppUser(null);
        setProfileError(null);
      }
    });
    return unsub;
  }, []);

  useEffect(() => {
    if (!fbUser) return;
    let active = true;
    setProfileLoading(true);
    setProfileError(null);
    apiJson<{ user: AppUser; settings: ErpSettings }>('/api/v1/me')
      .then((res) => {
        if (!active) return;
        setAppUser(res.user);
        setSettings(res.settings);
        // Role-specific landing screen (Table 24, p.22)
        if (res.user.roleName === 'Cashier') {
          setActiveModule('pos');
        } else {
          setActiveModule('dashboard');
        }
      })
      .catch((err) => {
        if (active) setProfileError(err instanceof Error ? err.message : 'Unable to load workspace profile.');
      })
      .finally(() => {
        if (active) setProfileLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fbUser]);

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setSearchOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSearchOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  useEffect(() => {
    if (!appUser) return;
    const q = globalQuery.trim();
    if (!q) {
      setSearchResults([]);
      setSearchLoading(false);
      return;
    }
    let active = true;
    setSearchLoading(true);
    const timer = window.setTimeout(() => {
      apiJson<{ results: SearchResultItem[] }>(`/api/v1/search?q=${encodeURIComponent(q)}`)
        .then((res) => {
          if (active) setSearchResults(res.results);
        })
        .catch(() => {
          if (active) setSearchResults([]);
        })
        .finally(() => {
          if (active) setSearchLoading(false);
        });
    }, 220);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [globalQuery, appUser]);

  const handleSignIn = async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    await logOut();
    setAppUser(null);
    setActiveModule('dashboard');
  };

  if (!authReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-sm text-slate-500">
        Loading IS GP-9 End Year Project / Retail ERP…
      </div>
    );
  }

  if (!fbUser) {
    return <LoginScreen onSignIn={handleSignIn} signingIn={signingIn} error={authError} />;
  }

  if (profileLoading || (!appUser && !profileError)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-sm text-slate-500">
        Initializing workspace…
      </div>
    );
  }

  if (profileError || !appUser) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 p-6">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <h1 className="text-lg font-semibold text-slate-900">Unable to open workspace</h1>
          <ErrorBanner message={profileError ?? 'Profile could not be loaded.'} />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={handleSignOut}
              className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-md cursor-pointer"
            >
              Sign out
            </button>
          </div>
        </div>
      </div>
    );
  }

  const visibleNav = NAV_ITEMS.filter((item) => item.visibleFor(appUser.roleName));
  const currentMeta = NAV_ITEMS.find((n) => n.key === activeModule) ?? NAV_ITEMS[0];

  const selectModule = (key: ModuleKey) => {
    setActiveModule(key);
    setMobileNavOpen(false);
  };

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      {/* Mobile Sidebar Backdrop */}
      {mobileNavOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-900/40 lg:hidden"
          onClick={() => setMobileNavOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Left Sidebar Navigation (248px) */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-[248px] bg-white border-r border-slate-200 flex flex-col transition-transform duration-200 lg:static lg:translate-x-0 no-print ${
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-14 px-5 flex items-center justify-between border-b border-slate-200 shrink-0">
          <span className="text-xs font-bold tracking-tight text-slate-900 leading-tight">
            IS GP-9 End Year Project / Retail ERP
          </span>
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            aria-label="Close navigation menu"
            className="lg:hidden p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-0.5" aria-label="Primary modules">
          {visibleNav.map(({ key, label, icon: Icon }) => {
            const active = activeModule === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => selectModule(key)}
                className={`w-full flex items-center gap-3 px-3 py-2 text-sm font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 shrink-0 space-y-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-slate-900 truncate">{appUser.fullName}</p>
            <p className="text-[11px] text-slate-500 truncate">{appUser.roleName} · {appUser.email}</p>
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 hover:bg-slate-50 rounded-md transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" /> Sign out
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-20 h-14 bg-white border-b border-slate-200 px-4 lg:px-6 flex items-center justify-between gap-4 no-print">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-1.5 text-slate-600 hover:bg-slate-100 rounded-md cursor-pointer shrink-0"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="hidden sm:inline text-slate-500 truncate">{settings.businessName}</span>
              <span className="hidden sm:inline text-slate-300" aria-hidden="true">/</span>
              <h1 className="font-semibold text-slate-900 truncate">{currentMeta.label}</h1>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 flex-1 justify-end min-w-0">
            <div ref={searchBoxRef} className="relative w-full max-w-[190px] sm:max-w-xs">
              <Search
                className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={globalQuery}
                onFocus={() => setSearchOpen(true)}
                onChange={(e) => {
                  setGlobalQuery(e.target.value);
                  setSearchOpen(true);
                }}
                placeholder="Search code, ID, doc #, name…"
                aria-label="Global quick search"
                className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-slate-400"
              />
              {searchOpen && globalQuery.trim().length > 0 && (
                <div
                  role="listbox"
                  aria-label="Search results"
                  className="absolute right-0 mt-1.5 w-72 sm:w-80 max-h-80 overflow-y-auto bg-white border border-slate-200 rounded-lg shadow-lg z-50 divide-y divide-slate-100"
                >
                  {searchLoading ? (
                    <p className="px-3 py-3 text-xs text-slate-500">Searching…</p>
                  ) : searchResults.length === 0 ? (
                    <p className="px-3 py-3 text-xs text-slate-500">
                      No matches for &ldquo;{globalQuery.trim()}&rdquo;.
                    </p>
                  ) : (
                    searchResults.map((item) => (
                      <button
                        key={`${item.type}-${item.id}`}
                        type="button"
                        role="option"
                        aria-selected={false}
                        onClick={() => {
                          selectModule(item.module);
                          setSearchOpen(false);
                          setGlobalQuery('');
                        }}
                        className="w-full text-left px-3 py-2 hover:bg-slate-50 transition-colors cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-slate-900 truncate">
                            {item.label}
                          </span>
                          <span className="text-[10px] uppercase tracking-wide text-slate-400 shrink-0">
                            {item.type.replace('_', ' ')}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500 truncate mt-0.5">{item.sublabel}</p>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
            <span className="hidden xl:inline text-xs text-slate-500 whitespace-nowrap">
              {appUser.roleName}
            </span>
            {activeModule !== 'pos' && hasPermission(appUser.roleName, 'sales_returns', 'EDIT') && (
              <button
                type="button"
                onClick={() => selectModule('pos')}
                className="px-3 sm:px-3.5 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                New sale
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-6 max-w-[1440px] w-full mx-auto">
          {activeModule === 'dashboard' && (
            <DashboardView
              userRole={appUser.roleName}
              onNavigate={selectModule}
              onQuickPr={() => selectModule('procurement')}
            />
          )}
          {activeModule === 'pos' && <PosView settings={settings} onNotify={notify} />}
          {activeModule === 'sales' && (
            <SalesHistoryView user={appUser} settings={settings} onNotify={notify} />
          )}
          {activeModule === 'products' && (
            <ProductsView user={appUser} currency={settings.currency} onNotify={notify} />
          )}
          {activeModule === 'inventory' && (
            <InventoryView
              user={appUser}
              currency={settings.currency}
              onNotify={notify}
              onRaisePr={() => selectModule('procurement')}
            />
          )}
          {activeModule === 'suppliers' && (
            <SuppliersView user={appUser} currency={settings.currency} onNotify={notify} />
          )}
          {activeModule === 'procurement' && (
            <ProcurementView
              user={appUser}
              settings={settings}
              onNotify={notify}
              onGoToReceiving={() => selectModule('receiving')}
            />
          )}
          {activeModule === 'receiving' && (
            <ReceivingView user={appUser} settings={settings} onNotify={notify} />
          )}
          {activeModule === 'reports' && <ReportsView user={appUser} currency={settings.currency} />}
          {activeModule === 'admin' && (
            <AdminView
              user={appUser}
              settings={settings}
              onSettingsUpdated={setSettings}
              onNotify={notify}
            />
          )}
        </main>
      </div>

      <ToastNotice
        message={toast?.message ?? null}
        tone={toast?.tone}
        onClose={() => setToast(null)}
      />
    </div>
  );
}
