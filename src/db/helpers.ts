import { eq, sql } from 'drizzle-orm';
import { db } from './index.ts';
import { auditEvents, docSequences, appSettings, roles, users } from './schema.ts';
import { formatDocNumber, type RoleName } from '../lib/erp-rules.ts';

export type DbOrTx = Pick<typeof db, 'select' | 'insert' | 'update' | 'delete' | 'execute'>;

export async function nextDocNumber(tx: DbOrTx, prefix: string, startAt = 1): Promise<string> {
  const existing = await tx
    .insert(docSequences)
    .values({ prefix, lastValue: startAt })
    .onConflictDoUpdate({
      target: docSequences.prefix,
      set: { lastValue: sql`${docSequences.lastValue} + 1` },
    })
    .returning({ lastValue: docSequences.lastValue });
  const seq = existing[0]?.lastValue ?? startAt;
  return formatDocNumber(prefix, seq, 6);
}

export async function writeAudit(
  tx: DbOrTx,
  params: {
    actorId: number | null;
    actorName: string;
    action: string;
    entityType: string;
    entityId?: string | number | null;
    summary: string;
    before?: unknown;
    after?: unknown;
  },
) {
  await tx.insert(auditEvents).values({
    actorId: params.actorId,
    actorName: params.actorName,
    action: params.action,
    entityType: params.entityType,
    entityId: params.entityId != null ? String(params.entityId) : null,
    summary: params.summary,
    beforeJson: params.before !== undefined ? JSON.stringify(params.before) : null,
    afterJson: params.after !== undefined ? JSON.stringify(params.after) : null,
  });
}

export interface ErpSettings {
  businessName: string;
  currency: string;
  taxRate: number;
  maxCashierDiscountPct: number;
  poDualApprovalThreshold: number;
  returnWindowDays: number;
  allowCreditSales: boolean;
  allowNegativeStockOverride: boolean;
}

export const DEFAULT_SETTINGS: ErpSettings = {
  businessName: 'My Retail Store',
  currency: 'USD',
  taxRate: 0.15,
  maxCashierDiscountPct: 10,
  poDualApprovalThreshold: 5000,
  returnWindowDays: 30,
  allowCreditSales: false,
  allowNegativeStockOverride: false,
};

export async function getSettings(executor: DbOrTx = db): Promise<ErpSettings> {
  const rows = await executor.select().from(appSettings);
  const map = new Map<string, string>();
  for (const r of rows) map.set(r.key, r.value);
  return {
    businessName: map.get('businessName') ?? DEFAULT_SETTINGS.businessName,
    currency: map.get('currency') ?? DEFAULT_SETTINGS.currency,
    taxRate: map.has('taxRate') ? Number(map.get('taxRate')) : DEFAULT_SETTINGS.taxRate,
    maxCashierDiscountPct: map.has('maxCashierDiscountPct')
      ? Number(map.get('maxCashierDiscountPct'))
      : DEFAULT_SETTINGS.maxCashierDiscountPct,
    poDualApprovalThreshold: map.has('poDualApprovalThreshold')
      ? Number(map.get('poDualApprovalThreshold'))
      : DEFAULT_SETTINGS.poDualApprovalThreshold,
    returnWindowDays: map.has('returnWindowDays')
      ? Number(map.get('returnWindowDays'))
      : DEFAULT_SETTINGS.returnWindowDays,
    allowCreditSales: map.has('allowCreditSales')
      ? map.get('allowCreditSales') === 'true'
      : DEFAULT_SETTINGS.allowCreditSales,
    allowNegativeStockOverride: map.has('allowNegativeStockOverride')
      ? map.get('allowNegativeStockOverride') === 'true'
      : DEFAULT_SETTINGS.allowNegativeStockOverride,
  };
}

export async function getStockBalanceMap(executor: DbOrTx = db): Promise<Map<number, number>> {
  const rows = await executor.execute(
    sql`SELECT product_id, COALESCE(SUM(quantity), 0)::text AS balance FROM stock_movements GROUP BY product_id`,
  );
  const map = new Map<number, number>();
  for (const row of rows.rows as Array<{ product_id: string | number; balance: string }>) {
    map.set(Number(row.product_id), Number(row.balance));
  }
  return map;
}

export async function getProductStockBalance(
  executor: DbOrTx,
  productId: number,
): Promise<number> {
  const rows = await executor.execute(
    sql`SELECT COALESCE(SUM(quantity), 0)::text AS balance FROM stock_movements WHERE product_id = ${productId}`,
  );
  const first = rows.rows[0] as { balance: string } | undefined;
  return first ? Number(first.balance) : 0;
}

export async function resolveOrCreateAppUser(params: {
  uid: string;
  email: string;
  emailVerified?: boolean;
  name?: string;
}) {
  const cleanEmail = params.email.trim().toLowerCase();
  const displayName = (params.name && params.name.trim()) || cleanEmail.split('@')[0] || 'Staff User';

  // Ensure roles exist
  const roleList = await db.select().from(roles);
  const roleMap = new Map<string, number>();
  for (const r of roleList) roleMap.set(r.name, r.id);

  // Check if user already exists by uid
  const byUid = await db.select().from(users).where(eq(users.uid, params.uid)).limit(1);
  if (byUid.length > 0) {
    const u = byUid[0];
    const [updated] = await db
      .update(users)
      .set({ lastLoginAt: new Date(), updatedAt: new Date() })
      .where(eq(users.id, u.id))
      .returning();
    const roleName =
      (roleList.find((r) => r.id === updated.roleId)?.name as RoleName) ?? 'Cashier';
    return {
      id: updated.id,
      uid: updated.uid,
      username: updated.username,
      email: updated.email,
      fullName: updated.fullName,
      roleId: updated.roleId,
      roleName,
      isActive: updated.isActive,
    };
  }

  // Check if user was pre-invited by email (only link unlinked records with verified emails)
  const byEmail = await db.select().from(users).where(eq(users.email, cleanEmail)).limit(1);
  if (byEmail.length > 0) {
    const u = byEmail[0];
    if (u.uid && u.uid !== params.uid) {
      throw Object.assign(
        new Error('Access denied. This email address is already linked to a different account.'),
        { status: 403 },
      );
    }
    if (params.emailVerified === false) {
      throw Object.assign(
        new Error('Access denied. Please verify your email address before signing in.'),
        { status: 403 },
      );
    }
    const [updated] = await db
      .update(users)
      .set({ uid: params.uid, lastLoginAt: new Date(), updatedAt: new Date() })
      .where(eq(users.id, u.id))
      .returning();
    const roleName =
      (roleList.find((r) => r.id === updated.roleId)?.name as RoleName) ?? 'Cashier';
    return {
      id: updated.id,
      uid: updated.uid,
      username: updated.username,
      email: updated.email,
      fullName: updated.fullName,
      roleId: updated.roleId,
      roleName,
      isActive: updated.isActive,
    };
  }

  // Bootstrap only when the users table is completely empty; afterwards, access is strictly invite-only
  const totalUsersRes = await db.execute(sql`SELECT COUNT(*)::int AS cnt FROM users`);
  const totalUsers = Number((totalUsersRes.rows[0] as { cnt: number } | undefined)?.cnt ?? 0);
  if (totalUsers > 0) {
    try {
      await writeAudit(db, {
        actorId: null,
        actorName: displayName,
        action: 'access.denied',
        entityType: 'auth',
        summary: `Blocked uninvited sign-in attempt for ${cleanEmail}`,
      });
    } catch (e) {
      console.error('Audit log write failed on blocked sign-in:', e);
    }
    throw Object.assign(
      new Error('Access denied. Your email has not been invited. Contact an administrator to request access.'),
      { status: 403 },
    );
  }

  if (params.emailVerified === false) {
    throw Object.assign(
      new Error('Access denied. Please verify your email address before signing in.'),
      { status: 403 },
    );
  }

  const targetRoleName: RoleName = 'Administrator';
  const roleId = roleMap.get(targetRoleName);
  if (!roleId) {
    throw new Error('Required ERP roles are not initialized.');
  }

  const baseUsername = cleanEmail.split('@')[0].replace(/[^a-z0-9_.-]/gi, '').slice(0, 36) || 'user';
  const existingUsername = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.username, baseUsername))
    .limit(1);
  const username = existingUsername.length > 0 ? `${baseUsername}_${Date.now().toString().slice(-4)}` : baseUsername;

  const [created] = await db
    .insert(users)
    .values({
      uid: params.uid,
      email: cleanEmail,
      username,
      fullName: displayName,
      roleId,
      isActive: true,
      lastLoginAt: new Date(),
    })
    .returning();

  await writeAudit(db, {
    actorId: created.id,
    actorName: created.fullName,
    action: 'user.register',
    entityType: 'user',
    entityId: created.id,
    summary: `Initial Administrator account provisioned for ${created.email}`,
  });

  return {
    id: created.id,
    uid: created.uid,
    username: created.username,
    email: created.email,
    fullName: created.fullName,
    roleId: created.roleId,
    roleName: targetRoleName,
    isActive: created.isActive,
  };
}

export function sanitizeDbError(error: unknown, fallback = 'Database operation failed.'): Error {
  const err = error as { code?: string; cause?: { code?: string } };
  const code = err?.code ?? err?.cause?.code;
  if (code === '23505') return new Error('A record with that unique value already exists.', { cause: error });
  if (code === '23503') return new Error('This record is referenced by other transactions and cannot be removed.', { cause: error });
  console.error('Database error:', error);
  return new Error(fallback, { cause: error });
}
