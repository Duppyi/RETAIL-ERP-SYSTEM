import { Router } from 'express';
import { desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  appSettings,
  auditEvents,
  goodsReceivedNotes,
  products,
  purchaseOrders,
  purchaseRequests,
  roles,
  sales,
  stockCounts,
  suppliers,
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

// Global role-scoped quick search matching codes, document numbers, numeric IDs, and names
adminRouter.get('/search', async (req: AuthRequest, res) => {
  try {
    const user = req.appUser!;
    const rawQ = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (rawQ.length < 1) {
      res.json({ results: [] });
      return;
    }
    const q = rawQ.toLowerCase();
    const pattern = `%${q}%`;
    const isNumeric = /^\d+$/.test(rawQ);
    const numId = isNumeric ? Number(rawQ) : null;
    const hasNumId = numId !== null && Number.isSafeInteger(numId) && numId > 0;

    type SearchItem = {
      type:
        | 'product'
        | 'sale'
        | 'purchase_request'
        | 'purchase_order'
        | 'grn'
        | 'stock_count'
        | 'supplier'
        | 'user';
      id: number;
      label: string;
      sublabel: string;
      module: string;
    };

    const tasks: Array<Promise<SearchItem[]>> = [];

    if (hasPermission(user.roleName, 'products_prices', 'VIEW')) {
      tasks.push(
        db
          .select({ id: products.id, code: products.code, name: products.name, status: products.status })
          .from(products)
          .where(
            sql`(LOWER(${products.code}) LIKE ${pattern} OR LOWER(${products.name}) LIKE ${pattern}${hasNumId ? sql` OR ${products.id} = ${numId}` : sql``})`,
          )
          .limit(6)
          .then((rows) =>
            rows.map((p) => ({
              type: 'product' as const,
              id: p.id,
              label: `${p.code} — ${p.name}`,
              sublabel: `ID #${p.id} · ${p.status}`,
              module: 'products',
            })),
          ),
      );
    }

    if (hasPermission(user.roleName, 'sales_returns', 'VIEW')) {
      const onlyMine = user.roleName === 'Cashier';
      tasks.push(
        db
          .select({
            id: sales.id,
            receiptNo: sales.receiptNo,
            total: sales.total,
            status: sales.status,
          })
          .from(sales)
          .where(
            sql`(LOWER(${sales.receiptNo}) LIKE ${pattern}${hasNumId ? sql` OR ${sales.id} = ${numId}` : sql``})${onlyMine ? sql` AND ${sales.userId} = ${user.id}` : sql``}`,
          )
          .orderBy(desc(sales.soldAt))
          .limit(6)
          .then((rows) =>
            rows.map((s) => ({
              type: 'sale' as const,
              id: s.id,
              label: s.receiptNo,
              sublabel: `ID #${s.id} · ${Number(s.total).toFixed(2)} · ${s.status.replace('_', ' ')}`,
              module: 'sales',
            })),
          ),
      );
    }

    if (hasPermission(user.roleName, 'purchase_requests', 'VIEW')) {
      tasks.push(
        db
          .select({
            id: purchaseRequests.id,
            prNo: purchaseRequests.prNo,
            status: purchaseRequests.status,
            notes: purchaseRequests.notes,
          })
          .from(purchaseRequests)
          .where(
            sql`(LOWER(${purchaseRequests.prNo}) LIKE ${pattern} OR LOWER(COALESCE(${purchaseRequests.notes}, '')) LIKE ${pattern}${hasNumId ? sql` OR ${purchaseRequests.id} = ${numId}` : sql``})`,
          )
          .orderBy(desc(purchaseRequests.createdAt))
          .limit(6)
          .then((rows) =>
            rows.map((pr) => ({
              type: 'purchase_request' as const,
              id: pr.id,
              label: pr.prNo,
              sublabel: `ID #${pr.id} · Purchase request · ${pr.status}`,
              module: 'procurement',
            })),
          ),
      );
    }

    if (hasPermission(user.roleName, 'purchase_orders', 'VIEW')) {
      tasks.push(
        db
          .select({
            id: purchaseOrders.id,
            poNo: purchaseOrders.poNo,
            status: purchaseOrders.status,
            supplierName: suppliers.name,
          })
          .from(purchaseOrders)
          .innerJoin(suppliers, eq(purchaseOrders.supplierId, suppliers.id))
          .where(
            sql`(LOWER(${purchaseOrders.poNo}) LIKE ${pattern} OR LOWER(${suppliers.name}) LIKE ${pattern}${hasNumId ? sql` OR ${purchaseOrders.id} = ${numId}` : sql``})`,
          )
          .orderBy(desc(purchaseOrders.createdAt))
          .limit(6)
          .then((rows) =>
            rows.map((po) => ({
              type: 'purchase_order' as const,
              id: po.id,
              label: `${po.poNo} — ${po.supplierName}`,
              sublabel: `ID #${po.id} · Purchase order · ${po.status.replace('_', ' ')}`,
              module: 'procurement',
            })),
          ),
      );
    }

    if (hasPermission(user.roleName, 'goods_receiving', 'VIEW')) {
      tasks.push(
        db
          .select({
            id: goodsReceivedNotes.id,
            grnNo: goodsReceivedNotes.grnNo,
            poNo: purchaseOrders.poNo,
            status: goodsReceivedNotes.status,
          })
          .from(goodsReceivedNotes)
          .innerJoin(purchaseOrders, eq(goodsReceivedNotes.poId, purchaseOrders.id))
          .where(
            sql`(LOWER(${goodsReceivedNotes.grnNo}) LIKE ${pattern} OR LOWER(${purchaseOrders.poNo}) LIKE ${pattern}${hasNumId ? sql` OR ${goodsReceivedNotes.id} = ${numId}` : sql``})`,
          )
          .orderBy(desc(goodsReceivedNotes.receivedAt))
          .limit(6)
          .then((rows) =>
            rows.map((g) => ({
              type: 'grn' as const,
              id: g.id,
              label: `${g.grnNo} (${g.poNo})`,
              sublabel: `ID #${g.id} · Goods received note · ${g.status}`,
              module: 'receiving',
            })),
          ),
      );
    }

    if (hasPermission(user.roleName, 'stock_counts', 'VIEW')) {
      tasks.push(
        db
          .select({
            id: stockCounts.id,
            countNo: stockCounts.countNo,
            status: stockCounts.status,
          })
          .from(stockCounts)
          .where(
            sql`(LOWER(${stockCounts.countNo}) LIKE ${pattern} OR LOWER(COALESCE(${stockCounts.notes}, '')) LIKE ${pattern}${hasNumId ? sql` OR ${stockCounts.id} = ${numId}` : sql``})`,
          )
          .orderBy(desc(stockCounts.createdAt))
          .limit(6)
          .then((rows) =>
            rows.map((sc) => ({
              type: 'stock_count' as const,
              id: sc.id,
              label: sc.countNo,
              sublabel: `ID #${sc.id} · Stock count · ${sc.status}`,
              module: 'inventory',
            })),
          ),
      );
    }

    if (hasPermission(user.roleName, 'suppliers', 'VIEW')) {
      tasks.push(
        db
          .select({
            id: suppliers.id,
            name: suppliers.name,
            contactName: suppliers.contactName,
            status: suppliers.status,
          })
          .from(suppliers)
          .where(
            sql`(LOWER(${suppliers.name}) LIKE ${pattern} OR LOWER(COALESCE(${suppliers.contactName}, '')) LIKE ${pattern} OR LOWER(COALESCE(${suppliers.email}, '')) LIKE ${pattern}${hasNumId ? sql` OR ${suppliers.id} = ${numId}` : sql``})`,
          )
          .limit(6)
          .then((rows) =>
            rows.map((sup) => ({
              type: 'supplier' as const,
              id: sup.id,
              label: sup.name,
              sublabel: `ID #${sup.id} · ${sup.contactName ? `${sup.contactName} · ` : ''}${sup.status}`,
              module: 'suppliers',
            })),
          ),
      );
    }

    if (hasPermission(user.roleName, 'users_roles', 'VIEW')) {
      tasks.push(
        db
          .select({
            id: users.id,
            fullName: users.fullName,
            email: users.email,
            username: users.username,
            roleName: roles.name,
          })
          .from(users)
          .innerJoin(roles, eq(users.roleId, roles.id))
          .where(
            sql`(LOWER(${users.fullName}) LIKE ${pattern} OR LOWER(${users.email}) LIKE ${pattern} OR LOWER(${users.username}) LIKE ${pattern}${hasNumId ? sql` OR ${users.id} = ${numId}` : sql``})`,
          )
          .limit(6)
          .then((rows) =>
            rows.map((u) => ({
              type: 'user' as const,
              id: u.id,
              label: u.fullName,
              sublabel: `ID #${u.id} · ${u.roleName} · ${u.email}`,
              module: 'admin',
            })),
          ),
      );
    }

    const grouped = await Promise.all(tasks);
    res.json({ results: grouped.flat() });
  } catch (error) {
    sendError(res, error, 500, 'Search failed.');
  }
});

// Role-aware operational dashboard (SCR-02 Table 24)
adminRouter.get('/dashboard', async (req: AuthRequest, res) => {
  try {
    const user = req.appUser!;
    const canSeeProfit = hasPermission(user.roleName, 'reports_profit', 'VIEW');
    const canSeeSales = hasPermission(user.roleName, 'sales_returns', 'VIEW');
    const canSeeProcurement =
      hasPermission(user.roleName, 'purchase_requests', 'VIEW') ||
      hasPermission(user.roleName, 'purchase_orders', 'VIEW');
    const canSeeReceiving = hasPermission(user.roleName, 'goods_receiving', 'VIEW');
    const canSeeCounts = hasPermission(user.roleName, 'stock_counts', 'VIEW');
    const canSeeAudit = hasPermission(user.roleName, 'audit_log', 'VIEW');
    const onlyOwnSales = user.roleName === 'Cashier';

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const tenDaysAgo = new Date(Date.now() - 10 * 86400_000);

    const [balanceMap, allProducts, recentAuditRows, settings] = await Promise.all([
      getStockBalanceMap(),
      db.select().from(products).where(eq(products.status, 'active')),
      canSeeAudit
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

    let todaySales: number | null = null;
    let todayOrders: number | null = null;
    let net10d: number | null = null;
    let salesTrend: Array<{ day: string; netSales: number; orders: number }> = [];
    let recentSales: Array<{ id: number; receiptNo: string; total: number; status: string; soldAt: Date }> = [];

    if (canSeeSales) {
      const salesRes = await db.execute(sql`
        SELECT
          COALESCE(SUM(CASE WHEN sold_at >= ${todayStart.toISOString()}::timestamptz THEN total ELSE 0 END), 0)::text AS today_sales,
          COALESCE(COUNT(CASE WHEN sold_at >= ${todayStart.toISOString()}::timestamptz THEN 1 END), 0)::int AS today_count,
          COALESCE(SUM(subtotal - discount_total), 0)::text AS total_net_sales
        FROM sales
        WHERE sold_at >= ${tenDaysAgo.toISOString()}::timestamptz
          ${onlyOwnSales ? sql`AND user_id = ${user.id}` : sql``}
      `);
      const salesAgg = salesRes.rows[0] as {
        today_sales: string;
        today_count: number;
        total_net_sales: string;
      };
      todaySales = roundMoney(Number(salesAgg?.today_sales ?? 0));
      todayOrders = Number(salesAgg?.today_count ?? 0);
      net10d = roundMoney(Number(salesAgg?.total_net_sales ?? 0));

      const dailyTrendRes = await db.execute(sql`
        SELECT
          TO_CHAR(sold_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
          COALESCE(SUM(subtotal - discount_total), 0)::text AS net_sales,
          COUNT(*)::int AS orders
        FROM sales
        WHERE sold_at >= ${tenDaysAgo.toISOString()}::timestamptz
          ${onlyOwnSales ? sql`AND user_id = ${user.id}` : sql``}
        GROUP BY day
        ORDER BY day ASC
      `);
      salesTrend = (dailyTrendRes.rows as Array<{ day: string; net_sales: string; orders: number }>).map((r) => ({
        day: r.day,
        netSales: roundMoney(Number(r.net_sales)),
        orders: Number(r.orders),
      }));

      const recentSalesRows = onlyOwnSales
        ? await db
            .select({
              id: sales.id,
              receiptNo: sales.receiptNo,
              total: sales.total,
              status: sales.status,
              soldAt: sales.soldAt,
            })
            .from(sales)
            .where(eq(sales.userId, user.id))
            .orderBy(desc(sales.soldAt))
            .limit(6)
        : await db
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

      recentSales = recentSalesRows.map((s) => ({ ...s, total: Number(s.total) }));
    }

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

    const [pendingPrs, pendingCounts, openPos] = await Promise.all([
      canSeeProcurement
        ? db.select({ id: purchaseRequests.id }).from(purchaseRequests).where(eq(purchaseRequests.status, 'submitted'))
        : Promise.resolve(null),
      canSeeCounts
        ? db.select({ id: stockCounts.id }).from(stockCounts).where(eq(stockCounts.status, 'submitted'))
        : Promise.resolve(null),
      canSeeProcurement || canSeeReceiving
        ? db
            .select({ id: purchaseOrders.id, status: purchaseOrders.status })
            .from(purchaseOrders)
            .where(sql`${purchaseOrders.status} IN ('draft', 'approved', 'partly_received')`)
        : Promise.resolve(null),
    ]);

    res.json({
      currency: settings.currency,
      canSeeProfit,
      canSeeSales,
      canSeeProcurement,
      canSeeReceiving,
      canSeeCounts,
      canSeeAudit,
      kpis: {
        todaySales,
        todayOrders,
        sales10d: net10d,
        grossProfit10d: canSeeProfit && net10d !== null ? roundMoney(net10d - cogs10d) : null,
        inventoryValue: canSeeProfit ? roundMoney(inventoryValue) : null,
        lowStockCount: lowStockItems.length,
        pendingPrCount: pendingPrs ? pendingPrs.length : null,
        pendingCountApprovals: pendingCounts ? pendingCounts.length : null,
        openPoCount: openPos ? openPos.length : null,
        readyToReceiveCount:
          openPos && canSeeReceiving
            ? openPos.filter((p) => p.status === 'approved' || p.status === 'partly_received').length
            : null,
      },
      lowStockItems: lowStockItems.slice(0, 6),
      salesTrend,
      recentSales,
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
