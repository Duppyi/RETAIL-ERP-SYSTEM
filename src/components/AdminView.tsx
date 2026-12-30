import React, { useEffect, useState } from 'react';
import { Plus, Search } from 'lucide-react';
import { apiJson } from '../lib/firebase.ts';
import { ROLE_PERMISSIONS, hasPermission, type ErpFunction, type RoleName } from '../lib/erp-rules.ts';
import type { AppUser, AuditEventRecord, ErpSettings, RoleRecord } from '../types/erp.ts';
import {
  EmptyState,
  ErrorBanner,
  Modal,
  StatusText,
  TableSkeleton,
  formatDateTime,
} from './ui.tsx';

export function AdminView({
  user,
  settings,
  onSettingsUpdated,
  onNotify,
}: {
  user: AppUser;
  settings: ErpSettings;
  onSettingsUpdated: (next: ErpSettings) => void;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}) {
  const canViewUsers = hasPermission(user.roleName, 'users_roles', 'VIEW');
  const canEditUsers = hasPermission(user.roleName, 'users_roles', 'EDIT');
  const canViewAudit = hasPermission(user.roleName, 'audit_log', 'VIEW');
  const canViewSettings = hasPermission(user.roleName, 'settings', 'VIEW');
  const canEditSettings = hasPermission(user.roleName, 'settings', 'EDIT');

  const [tab, setTab] = useState<'users' | 'audit' | 'settings' | 'matrix'>(
    canViewUsers ? 'users' : canViewAudit ? 'audit' : 'settings',
  );
  const [users, setUsers] = useState<AppUser[]>([]);
  const [roles, setRoles] = useState<RoleRecord[]>([]);
  const [events, setEvents] = useState<AuditEventRecord[]>([]);
  const [auditSearch, setAuditSearch] = useState('');
  const [userSearch, setUserSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [userModal, setUserModal] = useState(false);
  const [userForm, setUserForm] = useState({ fullName: '', email: '', username: '', roleId: '' });
  const [settingsForm, setSettingsForm] = useState<ErpSettings>(settings);

  useEffect(() => {
    setSettingsForm(settings);
  }, [settings]);

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [uRes, rRes, aRes] = await Promise.all([
        canViewUsers ? apiJson<{ users: AppUser[] }>('/api/v1/users') : Promise.resolve({ users: [] }),
        canViewUsers ? apiJson<{ roles: RoleRecord[] }>('/api/v1/roles') : Promise.resolve({ roles: [] }),
        canViewAudit ? apiJson<{ events: AuditEventRecord[] }>('/api/v1/audit') : Promise.resolve({ events: [] }),
      ]);
      setUsers(uRes.users);
      setRoles(rRes.roles);
      setEvents(aRes.events);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load administration records.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const createUser = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiJson('/api/v1/users', {
        method: 'POST',
        body: JSON.stringify({
          fullName: userForm.fullName.trim(),
          email: userForm.email.trim(),
          username: userForm.username.trim(),
          roleId: Number(userForm.roleId),
        }),
      });
      setUserModal(false);
      setUserForm({ fullName: '', email: '', username: '', roleId: '' });
      onNotify('Staff account created.');
      await loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create user.', 'error');
    }
  };

  const toggleUserActive = async (target: AppUser) => {
    try {
      await apiJson(`/api/v1/users/${target.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !target.isActive }),
      });
      onNotify(`${target.fullName} ${target.isActive ? 'deactivated' : 'activated'}.`);
      await loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Update failed.', 'error');
    }
  };

  const changeUserRole = async (target: AppUser, roleId: number) => {
    try {
      await apiJson(`/api/v1/users/${target.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ roleId }),
      });
      onNotify(`Updated role for ${target.fullName}.`);
      await loadData();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Role update failed.', 'error');
    }
  };

  const saveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiJson<{ settings: ErpSettings }>('/api/v1/settings', {
        method: 'PUT',
        body: JSON.stringify(settingsForm),
      });
      onSettingsUpdated(res.settings);
      onNotify('ERP settings saved.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save settings.', 'error');
    }
  };

  const filteredEvents = events.filter((ev) => {
    const q = auditSearch.trim().toLowerCase();
    return !q || `${ev.id} ${ev.actorName} ${ev.action} ${ev.entityType} ${ev.summary}`.toLowerCase().includes(q);
  });

  const filteredUsers = users.filter((u) => {
    const q = userSearch.trim().toLowerCase();
    return !q || `${u.id} ${u.fullName} ${u.email} ${u.username} ${u.roleName}`.toLowerCase().includes(q);
  });

  const roleNames: RoleName[] = ['Administrator', 'Manager', 'Cashier', 'Storekeeper', 'Procurement officer'];
  const fnLabels: Array<{ key: ErpFunction; label: string }> = [
    { key: 'users_roles', label: 'Users & roles' },
    { key: 'products_prices', label: 'Products & prices' },
    { key: 'sales_returns', label: 'Sales & returns' },
    { key: 'cash_closing', label: 'Cash closing' },
    { key: 'stock_counts', label: 'Stock counts' },
    { key: 'suppliers', label: 'Suppliers' },
    { key: 'purchase_requests', label: 'Purchase requests' },
    { key: 'purchase_orders', label: 'Purchase orders' },
    { key: 'goods_receiving', label: 'Goods receiving' },
    { key: 'reports_profit', label: 'Cost & profit reports' },
    { key: 'audit_log', label: 'Audit log' },
  ];

  return (
    <div className="space-y-4">
      <ErrorBanner message={error} onDismiss={() => setError(null)} />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-md">
          {canViewUsers && (
            <button
              type="button"
              onClick={() => setTab('users')}
              className={`px-3 py-1.5 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${tab === 'users' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
            >
              Users &amp; roles
            </button>
          )}
          <button
            type="button"
            onClick={() => setTab('matrix')}
            className={`px-3 py-1.5 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${tab === 'matrix' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
          >
            Permission matrix
          </button>
          {canViewAudit && (
            <button
              type="button"
              onClick={() => setTab('audit')}
              className={`px-3 py-1.5 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${tab === 'audit' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
            >
              Audit log ({events.length})
            </button>
          )}
          {canViewSettings && (
            <button
              type="button"
              onClick={() => setTab('settings')}
              className={`px-3 py-1.5 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${tab === 'settings' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
            >
              Settings
            </button>
          )}
        </div>

        {tab === 'users' && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-56">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={userSearch}
                onChange={(e) => setUserSearch(e.target.value)}
                placeholder="Search name, email, role, ID…"
                aria-label="Search users"
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-200 rounded-md"
              />
            </div>
            {canEditUsers && (
              <button
                type="button"
                onClick={() => {
                  setUserForm({ fullName: '', email: '', username: '', roleId: roles[2] ? String(roles[2].id) : '' });
                  setUserModal(true);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-md cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Add staff
              </button>
            )}
          </div>
        )}
        {tab === 'audit' && (
          <input
            type="text"
            value={auditSearch}
            onChange={(e) => setAuditSearch(e.target.value)}
            placeholder="Filter by actor, action, entity…"
            aria-label="Filter audit log"
            className="px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-md w-64"
          />
        )}
      </div>

      {tab === 'users' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {loading ? (
            <TableSkeleton cols={5} rows={5} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-xs text-slate-500 font-medium bg-slate-50/70">
                    <th className="px-4 py-2.5">Name</th>
                    <th className="px-4 py-2.5">Email</th>
                    <th className="px-4 py-2.5">Role</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5">Last login</th>
                    {canEditUsers && <th className="px-4 py-2.5 text-right">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredUsers.map((u) => (
                    <tr key={u.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5">
                        <p className="font-medium text-slate-900 text-xs">{u.fullName}</p>
                        <p className="font-mono text-[11px] text-slate-500">@{u.username}</p>
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-600">{u.email}</td>
                      <td className="px-4 py-2.5 text-xs">
                        {canEditUsers ? (
                          <select
                            value={u.roleId}
                            onChange={(e) => changeUserRole(u, Number(e.target.value))}
                            aria-label={`Role for ${u.fullName}`}
                            className="px-2 py-1 text-xs border border-slate-200 rounded bg-white"
                          >
                            {roles.map((r) => (
                              <option key={r.id} value={r.id}>{r.name}</option>
                            ))}
                          </select>
                        ) : (
                          u.roleName
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-xs"><StatusText status={u.isActive ? 'active' : 'inactive'} /></td>
                      <td className="px-4 py-2.5 text-xs text-slate-500">{formatDateTime(u.lastLoginAt)}</td>
                      {canEditUsers && (
                        <td className="px-4 py-2.5 text-right">
                          {u.id !== user.id && (
                            <button
                              type="button"
                              onClick={() => toggleUserActive(u)}
                              className={`text-xs font-medium cursor-pointer ${u.isActive ? 'text-red-700 hover:text-red-900' : 'text-emerald-700 hover:text-emerald-900'}`}
                            >
                              {u.isActive ? 'Deactivate' : 'Activate'}
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'matrix' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-200">
            <p className="text-xs text-slate-600">
              Server-enforced permissions per role (A = approve, E = create/edit, V = view, Own = own records only, — = none).
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-600">
                  <th className="px-4 py-2.5">Function</th>
                  {roleNames.map((rn) => (
                    <th key={rn} className="px-3 py-2.5 text-center whitespace-nowrap">{rn}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {fnLabels.map(({ key, label }) => (
                  <tr key={key}>
                    <td className="px-4 py-2.5 font-medium text-slate-900">{label}</td>
                    {roleNames.map((rn) => {
                      const levels = ROLE_PERMISSIONS[rn][key];
                      const codes = levels
                        .filter((l) => l !== 'NONE')
                        .map((l) => (l === 'APPROVE' ? 'A' : l === 'EDIT' ? 'E' : l === 'VIEW' ? 'V' : 'Own'));
                      return (
                        <td key={rn} className="px-3 py-2.5 text-center font-mono text-slate-700">
                          {codes.length > 0 ? codes.join('/') : '—'}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'audit' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {filteredEvents.length === 0 ? (
            <EmptyState title="No audit events match" description="Try clearing the search filter." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500 font-medium">
                    <th className="px-4 py-2.5">Timestamp</th>
                    <th className="px-4 py-2.5">Actor</th>
                    <th className="px-4 py-2.5">Action</th>
                    <th className="px-4 py-2.5">Summary</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredEvents.map((ev) => (
                    <tr key={ev.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 text-slate-500 whitespace-nowrap font-mono">{formatDateTime(ev.createdAt)}</td>
                      <td className="px-4 py-2.5 font-medium text-slate-900 whitespace-nowrap">{ev.actorName}</td>
                      <td className="px-4 py-2.5 font-mono text-slate-700 whitespace-nowrap">{ev.action}</td>
                      <td className="px-4 py-2.5 text-slate-700">{ev.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'settings' && (
        <form onSubmit={saveSettings} className="bg-white border border-slate-200 rounded-lg p-6 max-w-2xl space-y-5">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Business rules &amp; tax configuration</h2>
            <p className="text-xs text-slate-500 mt-0.5">Changes apply immediately across POS checkout, returns, and approvals.</p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="block text-xs font-medium text-slate-700">
              Store / business name
              <input
                disabled={!canEditSettings}
                value={settingsForm.businessName}
                onChange={(e) => setSettingsForm((s) => ({ ...s, businessName: e.target.value }))}
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md disabled:bg-slate-50"
              />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Currency code
              <input
                disabled={!canEditSettings}
                value={settingsForm.currency}
                onChange={(e) => setSettingsForm((s) => ({ ...s, currency: e.target.value.toUpperCase() }))}
                className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md disabled:bg-slate-50"
              />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              VAT / Tax rate (decimal, e.g. 0.15 = 15%)
              <input
                disabled={!canEditSettings}
                type="number"
                step="0.01"
                min="0"
                max="0.5"
                value={settingsForm.taxRate}
                onChange={(e) => setSettingsForm((s) => ({ ...s, taxRate: Number(e.target.value) }))}
                className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md disabled:bg-slate-50"
              />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Max cashier discount (%)
              <input
                disabled={!canEditSettings}
                type="number"
                step="0.5"
                min="0"
                max="100"
                value={settingsForm.maxCashierDiscountPct}
                onChange={(e) => setSettingsForm((s) => ({ ...s, maxCashierDiscountPct: Number(e.target.value) }))}
                className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md disabled:bg-slate-50"
              />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Return window (days)
              <input
                disabled={!canEditSettings}
                type="number"
                min="1"
                max="365"
                value={settingsForm.returnWindowDays}
                onChange={(e) => setSettingsForm((s) => ({ ...s, returnWindowDays: Number(e.target.value) }))}
                className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md disabled:bg-slate-50"
              />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              PO dual-approval threshold
              <input
                disabled={!canEditSettings}
                type="number"
                min="0"
                value={settingsForm.poDualApprovalThreshold}
                onChange={(e) => setSettingsForm((s) => ({ ...s, poDualApprovalThreshold: Number(e.target.value) }))}
                className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md disabled:bg-slate-50"
              />
            </label>
          </div>
          <div className="space-y-2.5 pt-2 border-t border-slate-100 text-xs">
            <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
              <input
                disabled={!canEditSettings}
                type="checkbox"
                checked={settingsForm.allowCreditSales}
                onChange={(e) => setSettingsForm((s) => ({ ...s, allowCreditSales: e.target.checked }))}
              />
              Allow credit / underpaid sales (BR-08)
            </label>
            <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
              <input
                disabled={!canEditSettings}
                type="checkbox"
                checked={settingsForm.allowNegativeStockOverride}
                onChange={(e) => setSettingsForm((s) => ({ ...s, allowNegativeStockOverride: e.target.checked }))}
              />
              Allow manager negative stock override (BR-01)
            </label>
          </div>
          {canEditSettings && (
            <div className="flex justify-end">
              <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer">
                Save settings
              </button>
            </div>
          )}
        </form>
      )}

      <Modal open={userModal} title="Add staff account" subtitle="Only listed email addresses can sign in with Google. Access activates automatically on first sign-in." onClose={() => setUserModal(false)} maxWidth="max-w-md">
        <form onSubmit={createUser} className="space-y-3">
          <label className="block text-xs font-medium text-slate-700">
            Full name
            <input required value={userForm.fullName} onChange={(e) => setUserForm((f) => ({ ...f, fullName: e.target.value }))} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md" />
          </label>
          <label className="block text-xs font-medium text-slate-700">
            Username
            <input required value={userForm.username} onChange={(e) => setUserForm((f) => ({ ...f, username: e.target.value }))} placeholder="jane.d" className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md" />
          </label>
          <label className="block text-xs font-medium text-slate-700">
            Google account email
            <input required type="email" value={userForm.email} onChange={(e) => setUserForm((f) => ({ ...f, email: e.target.value }))} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md" />
          </label>
          <label className="block text-xs font-medium text-slate-700">
            Assigned role
            <select required value={userForm.roleId} onChange={(e) => setUserForm((f) => ({ ...f, roleId: e.target.value }))} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white">
              {roles.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
          </label>
          <div className="flex justify-end gap-2 pt-3">
            <button type="button" onClick={() => setUserModal(false)} className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-md cursor-pointer">Cancel</button>
            <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-md cursor-pointer">Create staff</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
