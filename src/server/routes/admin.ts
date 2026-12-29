import { Router } from 'express';
import { desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  appSettings,
  auditEvents,
  products,
  purchaseOrders,
  purchaseRequests,
  roles,
  sales,
  stockCounts,
  users,
} from '../../db/schema.ts';
import { getSettings, getStockBalanceMap, writeAudit } from '../../db/helpers.ts';
import { type AuthRequest } from '../../middleware/auth.ts';
import { parsePositiveInt, requirePerm, sendError } from '../context.ts';
import { hasPermission, isLowStock, roundMoney } from '../../lib/erp-rules.ts';

export const adminRouter = Router();

// Current signed-in user + settings + role permissions
adminRouter.get('/me', async (req: AuthRequest, res) => {
  try {
    const user = req.appUser!;
    const settings = await getSettings();
    const canSeeProfit = hasPermission(user.roleName, 'reports_profit', 'VIEW');
    res.json({ user, settings, canSeeProfit });
  } catch (error) {
    sendError(res, error, 500, 'Failed to load profile.');
  }
});

// Role-aware operational dashboard
adminRouter.get('/dashboard', async (req: AuthRequest, res) => {
  try {
    const user = req.appUser!;
    const canSeeProfit = hasPermission(user.roleName, 'reports_profit', 'VIEW');
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const tenDaysAgo = new Date(Date.now() - 10 * 86400_000);

    const [balanceMap, allProducts, recentAuditRows, settings] = await Promise.all([
      getStockBalanceMap(),
      db.select().from(products).where(eq(products.status, 'active')),
      hasPermission(user.roleName, 'audit_log', 'VIEW')
        ? db.select().from(auditEvents).orderBy(desc(auditEvents.createdAt)).limit(8)
        : Promise.resolve([]),
      getSettings(),
    ]);

    const lowStockItems = allProducts
      .map((p) => {
        const balance = balanceMap.get(p.id) ?? 0;
        const reorderLevel = Number(p.reorderLevel);
        return {
          id: p.id,
          code: p.code,
          name: p.name,
          unit: p.unit,
          balance,
          reorderLevel,
          costPrice: canSeeProfit ? Number(p.costPrice) : undefined,
        };
      })
      .filter((p) => isLowStock(p.balance, p.reorderLevel))
      .sort((a, b) => a.balance - a.reorderLevel - (b.balance - b.reorderLevel));

    const salesRes = await db.execute(sql`
      SELECT
        COALESCE(SUM(CASE WHEN sold_at >= ${todayStart.toISOString()}::timestamptz THEN total ELSE 0 END), 0)::text AS today_sales,
        COALESCE(COUNT(CASE WHEN sold_at >= ${todayStart.toISOString()}::timestamptz THEN 1 END), 0)::int AS today_count,
        COALESCE(SUM(subtotal - discount_total), 0)::text AS total_net_sales
      FROM sales
      WHERE sold_at >= ${tenDaysAgo.toISOString()}::timestamptz
    `);
    const salesAgg = salesRes.rows[0] as {
      today_sales: string;
      today_count: number;
      total_net_sales: string;
    };

    let cogs10d = 0;
    let inventoryValue = 0;
    if (canSeeProfit) {
      const cogsRes = await db.execute(sql`
        SELECT COALESCE(SUM((si.quantity - si.returned_qty) * si.unit_cost), 0)::text AS cogs
        FROM sale_items si
        INNER JOIN sales s ON s.sale_id = si.sale_id
        WHERE s.sold_at >= ${tenDaysAgo.toISOString()}::timestamptz
      `);
      cogs10d = Number((cogsRes.rows[0] as { cogs: string } | undefined)?.cogs ?? 0);
      for (const p of allProducts) {
        inventoryValue += Math.max(0, balanceMap.get(p.id) ?? 0) * Number(p.costPrice);
      }
    }

    const dailyTrendRes = await db.execute(sql`
      SELECT
        TO_CHAR(sold_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
        COALESCE(SUM(subtotal - discount_total), 0)::text AS net_sales,
        COUNT(*)::int AS orders
      FROM sales
      WHERE sold_at >= ${tenDaysAgo.toISOString()}::timestamptz
      GROUP BY day
      ORDER BY day ASC
    `);

    const [pendingPrs, pendingCounts, openPos] = await Promise.all([
      db.select({ id: purchaseRequests.id }).from(purchaseRequests).where(eq(purchaseRequests.status, 'submitted')),
      db.select({ id: stockCounts.id }).from(stockCounts).where(eq(stockCounts.status, 'submitted')),
      db
        .select({ id: purchaseOrders.id, status: purchaseOrders.status })
        .from(purchaseOrders)
        .where(sql`${purchaseOrders.status} IN ('draft', 'approved', 'partly_received')`),
    ]);

    const recentSalesRows = await db
      .select({
        id: sales.id,
        receiptNo: sales.receiptNo,
        total: sales.total,
        status: sales.status,
        soldAt: sales.soldAt,
      })
      .from(sales)
      .orderBy(desc(sales.soldAt))
      .limit(6);

    const net10d = Number(salesAgg?.total_net_sales ?? 0);

    res.json({
      currency: settings.currency,
      canSeeProfit,
      kpis: {
        todaySales: roundMoney(Number(salesAgg?.today_sales ?? 0)),
        todayOrders: Number(salesAgg?.today_count ?? 0),
        sales10d: roundMoney(net10d),
        grossProfit10d: canSeeProfit ? roundMoney(net10d - cogs10d) : null,
        inventoryValue: canSeeProfit ? roundMoney(inventoryValue) : null,
        lowStockCount: lowStockItems.length,
        pendingPrCount: pendingPrs.length,
        pendingCountApprovals: pendingCounts.length,
        openPoCount: openPos.length,
        readyToReceiveCount: openPos.filter((p) => p.status === 'approved' || p.status === 'partly_received').length,
      },
      lowStockItems: lowStockItems.slice(0, 6),
      salesTrend: (dailyTrendRes.rows as Array<{ day: string; net_sales: string; orders: number }>).map((r) => ({
        day: r.day,
        netSales: roundMoney(Number(r.net_sales)),
        orders: Number(r.orders),
      })),
      recentSales: recentSalesRows.map((s) => ({ ...s, total: Number(s.total) })),
      recentAudit: recentAuditRows,
    });
  } catch (error) {
    sendError(res, error, 500, 'Failed to load dashboard summary.');
  }
});

// Roles list
adminRouter.get('/roles', requirePerm('users_roles', 'VIEW'), async (_req, res) => {
  try {
    const rows = await db.select().from(roles).orderBy(roles.id);
    res.json({ roles: rows });
  } catch (error) {
    sendError(res, error, 500, 'Failed to load roles.');
  }
});

// Users list
adminRouter.get('/users', requirePerm('users_roles', 'VIEW'), async (_req, res) => {
  try {
    const rows = await db
      .select({
        id: users.id,
        uid: users.uid,
        username: users.username,
        email: users.email,
        fullName: users.fullName,
        roleId: users.roleId,
        roleName: roles.name,
        isActive: users.isActive,
        lastLoginAt: users.lastLoginAt,
        createdAt: users.createdAt,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .orderBy(users.id);
    res.json({ users: rows });
  } catch (error) {
    sendError(res, error, 500, 'Failed to load users.');
  }
});

const createUserSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(150),
  username: z.string().trim().min(3).max(50).regex(/^[a-zA-Z0-9._-]+$/),
  roleId: z.number().int().positive(),
});

adminRouter.post('/users', requirePerm('users_roles', 'EDIT'), async (req: AuthRequest, res) => {
  const parsed = createUserSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid user details.' });
    return;
  }
  try {
    const actor = req.appUser!;
    const [created] = await db
      .insert(users)
      .values({
        fullName: parsed.data.fullName,
        email: parsed.data.email.toLowerCase(),
        username: parsed.data.username,
        roleId: parsed.data.roleId,
        isActive: true,
      })
      .returning();

    await writeAudit(db, {
      actorId: actor.id,
      actorName: actor.fullName,
      action: 'user.created',
      entityType: 'user',
      entityId: created.id,
      summary: `Created user ${created.fullName} (${created.email})`,
      after: { username: created.username, roleId: created.roleId },
    });

    res.status(201).json({ user: created });
  } catch (error) {
    sendError(res, error, 500, 'Failed to create user.');
  }
});

const updateUserSchema = z.object({
  fullName: z.string().trim().min(2).max(100).optional(),
  roleId: z.number().int().positive().optional(),
  isActive: z.boolean().optional(),
});

adminRouter.patch('/users/:id', requirePerm('users_roles', 'EDIT'), async (req: AuthRequest, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid user ID.' });
    return;
  }
  const parsed = updateUserSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid update payload.' });
    return;
  }
  try {
    const actor = req.appUser!;
    const [existing] = await db.select().from(users).where(eq(users.id, id)).limit(1);
    if (!existing) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    if (existing.id === actor.id && parsed.data.isActive === false) {
      res.status(400).json({ error: 'You cannot deactivate your own active session account.' });
      return;
    }

    const [updated] = await db
      .update(users)
      .set({
        fullName: parsed.data.fullName ?? existing.fullName,
        roleId: parsed.data.roleId ?? existing.roleId,
        isActive: parsed.data.isActive ?? existing.isActive,
        updatedAt: new Date(),
      })
      .where(eq(users.id, id))
      .returning();

    await writeAudit(db, {
      actorId: actor.id,
      actorName: actor.fullName,
      action: 'user.updated',
      entityType: 'user',
      entityId: updated.id,
      summary: `Updated user ${updated.fullName} (roleId: ${updated.roleId}, active: ${updated.isActive})`,
      before: { roleId: existing.roleId, isActive: existing.isActive },
      after: { roleId: updated.roleId, isActive: updated.isActive },
    });

    res.json({ user: updated });
  } catch (error) {
    sendError(res, error, 500, 'Failed to update user.');
  }
});

// Audit log (read-only)
adminRouter.get('/audit', requirePerm('audit_log', 'VIEW'), async (req, res) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const entityType = typeof req.query.entityType === 'string' ? req.query.entityType.trim() : '';
    const rows = await db
      .select()
      .from(auditEvents)
      .orderBy(desc(auditEvents.createdAt))
      .limit(200);
    const filtered = rows.filter((r) => {
      if (entityType && r.entityType !== entityType) return false;
      if (q) {
        const hay = `${r.actorName} ${r.action} ${r.entityType} ${r.summary}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    res.json({ events: filtered });
  } catch (error) {
    sendError(res, error, 500, 'Failed to load audit log.');
  }
});

// Settings
adminRouter.get('/settings', requirePerm('settings', 'VIEW'), async (_req, res) => {
  try {
    const settings = await getSettings();
    res.json({ settings });
  } catch (error) {
    sendError(res, error, 500, 'Failed to load settings.');
  }
});

const settingsSchema = z.object({
  businessName: z.string().trim().min(2).max(120),
  currency: z.string().trim().min(3).max(6),
  taxRate: z.number().min(0).max(0.5),
  maxCashierDiscountPct: z.number().min(0).max(100),
  poDualApprovalThreshold: z.number().min(0),
  returnWindowDays: z.number().int().min(1).max(365),
  allowCreditSales: z.boolean(),
  allowNegativeStockOverride: z.boolean(),
});

adminRouter.put('/settings', requirePerm('settings', 'EDIT'), async (req: AuthRequest, res) => {
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid settings values.' });
    return;
  }
  try {
    const actor = req.appUser!;
    const before = await getSettings();
    const entries = Object.entries(parsed.data);
    await db.transaction(async (tx) => {
      for (const [key, val] of entries) {
        await tx
          .insert(appSettings)
          .values({ key, value: String(val), updatedAt: new Date() })
          .onConflictDoUpdate({
            target: appSettings.key,
            set: { value: String(val), updatedAt: new Date() },
          });
      }
      await writeAudit(tx, {
        actorId: actor.id,
        actorName: actor.fullName,
        action: 'settings.updated',
        entityType: 'settings',
        summary: 'Updated ERP business rules and tax settings',
        before,
        after: parsed.data,
      });
    });
    res.json({ settings: parsed.data });
  } catch (error) {
    sendError(res, error, 500, 'Failed to save settings.');
  }
});
