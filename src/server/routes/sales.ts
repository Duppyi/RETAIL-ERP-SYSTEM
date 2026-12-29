import { Router } from 'express';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  cashSessions,
  payments,
  products,
  returnItems,
  returns,
  saleItems,
  sales,
  stockMovements,
  users,
} from '../../db/schema.ts';
import {
  getProductStockBalance,
  getSettings,
  nextDocNumber,
  writeAudit,
} from '../../db/helpers.ts';
import { type AuthRequest } from '../../middleware/auth.ts';
import { parsePositiveInt, requirePerm, sendError } from '../context.ts';
import {
  calculateSaleTotals,
  computeCashVariance,
  hasPermission,
  roundMoney,
  validateDiscountApproval,
  validatePaymentSufficiency,
  validateReturnQty,
} from '../../lib/erp-rules.ts';

export const salesRouter = Router();

// Cash Sessions (FR-SAL-007)
salesRouter.get('/cash-sessions', requirePerm('cash_closing', 'VIEW'), async (req: AuthRequest, res) => {
  try {
    const user = req.appUser!;
    const rows = await db
      .select({
        id: cashSessions.id,
        sessionNo: cashSessions.sessionNo,
        userId: cashSessions.userId,
        cashierName: users.fullName,
        openedAt: cashSessions.openedAt,
        openingFloat: cashSessions.openingFloat,
        closedAt: cashSessions.closedAt,
        expectedCash: cashSessions.expectedCash,
        countedCash: cashSessions.countedCash,
        variance: cashSessions.variance,
        varianceReason: cashSessions.varianceReason,
        reviewedAt: cashSessions.reviewedAt,
        status: cashSessions.status,
      })
      .from(cashSessions)
      .innerJoin(users, eq(cashSessions.userId, users.id))
      .orderBy(desc(cashSessions.openedAt))
      .limit(50);

    const visible =
      user.roleName === 'Cashier' ? rows.filter((r) => r.userId === user.id) : rows;

    // Attach live cash sales sum for open sessions
    const enriched = await Promise.all(
      visible.map(async (s) => {
        let cashSalesNet = 0;
        if (s.status === 'open') {
          const payRes = await db.execute(sql`
            SELECT COALESCE(SUM(p.amount), 0)::text AS total
            FROM payments p
            INNER JOIN sales sa ON sa.sale_id = p.sale_id
            WHERE sa.cash_session_id = ${s.id} AND p.method = 'cash'
          `);
          cashSalesNet = Number((payRes.rows[0] as { total: string } | undefined)?.total ?? 0);
        }
        return {
          ...s,
          openingFloat: Number(s.openingFloat),
          expectedCash: s.expectedCash !== null ? Number(s.expectedCash) : roundMoney(Number(s.openingFloat) + cashSalesNet),
          countedCash: s.countedCash !== null ? Number(s.countedCash) : null,
          variance: s.variance !== null ? Number(s.variance) : null,
          liveCashSales: roundMoney(cashSalesNet),
        };
      }),
    );

    res.json({ sessions: enriched });
  } catch (error) {
    sendError(res, error, 500, 'Failed to load cash sessions.');
  }
});

salesRouter.post('/cash-sessions/open', requirePerm('cash_closing', 'EDIT'), async (req: AuthRequest, res) => {
  const parsed = z.object({ openingFloat: z.number().min(0).max(1_000_000) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Opening float must be zero or greater.' });
    return;
  }
  try {
    const actor = req.appUser!;
    const existingOpen = await db
      .select()
      .from(cashSessions)
      .where(and(eq(cashSessions.userId, actor.id), eq(cashSessions.status, 'open')))
      .limit(1);
    if (existingOpen.length > 0) {
      res.status(409).json({ error: `You already have an open cash session (${existingOpen[0].sessionNo}).` });
      return;
    }

    const session = await db.transaction(async (tx) => {
      const sessionNo = await nextDocNumber(tx, 'CS', 1);
      const [created] = await tx
        .insert(cashSessions)
        .values({
          sessionNo,
          userId: actor.id,
          openingFloat: parsed.data.openingFloat.toFixed(2),
          status: 'open',
        })
        .returning();
      await writeAudit(tx, {
        actorId: actor.id,
        actorName: actor.fullName,
        action: 'cash_session.opened',
        entityType: 'cash_session',
        entityId: created.id,
        summary: `Opened cash session ${sessionNo} with float ${parsed.data.openingFloat.toFixed(2)}`,
      });
      return created;
    });

    res.status(201).json({ session });
  } catch (error) {
    sendError(res, error, 500, 'Failed to open cash session.');
  }
});

salesRouter.post('/cash-sessions/:id/close', requirePerm('cash_closing', 'EDIT'), async (req: AuthRequest, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid session ID.' });
    return;
  }
  const parsed = z
    .object({
      countedCash: z.number().min(0),
      varianceReason: z.string().trim().max(250).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid counted cash amount.' });
    return;
  }
  try {
    const actor = req.appUser!;
    const result = await db.transaction(async (tx) => {
      const [session] = await tx
        .select()
        .from(cashSessions)
        .where(eq(cashSessions.id, id))
        .limit(1);
      if (!session) throw Object.assign(new Error('Cash session not found.'), { status: 404 });
      if (session.status !== 'open') throw Object.assign(new Error('Session is already closed.'), { status: 409 });
      if (actor.roleName === 'Cashier' && session.userId !== actor.id) {
        throw Object.assign(new Error('You can only close your own cash session.'), { status: 403 });
      }

      const payRes = await tx.execute(sql`
        SELECT COALESCE(SUM(p.amount), 0)::text AS total
        FROM payments p
        INNER JOIN sales sa ON sa.sale_id = p.sale_id
        WHERE sa.cash_session_id = ${session.id} AND p.method = 'cash'
      `);
      const cashSales = Number((payRes.rows[0] as { total: string } | undefined)?.total ?? 0);
      const { expectedCash, variance } = computeCashVariance(
        Number(session.openingFloat),
        cashSales,
        parsed.data.countedCash,
      );
      if (Math.abs(variance) > 0.009 && (!parsed.data.varianceReason || !parsed.data.varianceReason.trim())) {
        throw Object.assign(
          new Error(`A variance reason is required for difference of ${variance.toFixed(2)}.`),
          { status: 400 },
        );
      }

      const [updated] = await tx
        .update(cashSessions)
        .set({
          closedAt: new Date(),
          expectedCash: expectedCash.toFixed(2),
          countedCash: parsed.data.countedCash.toFixed(2),
          variance: variance.toFixed(2),
          varianceReason: parsed.data.varianceReason?.trim() || null,
          status: 'closed',
          updatedAt: new Date(),
        })
        .where(eq(cashSessions.id, session.id))
        .returning();

      await writeAudit(tx, {
        actorId: actor.id,
        actorName: actor.fullName,
        action: 'cash_session.closed',
        entityType: 'cash_session',
        entityId: updated.id,
        summary: `Closed ${updated.sessionNo}: expected ${expectedCash.toFixed(2)}, counted ${parsed.data.countedCash.toFixed(2)}, variance ${variance.toFixed(2)}`,
      });
      return updated;
    });

    res.json({ session: result });
  } catch (error) {
    const status = (error as { status?: number })?.status ?? 500;
    sendError(res, error, status, 'Failed to close cash session.');
  }
});

salesRouter.post('/cash-sessions/:id/review', requirePerm('cash_closing', 'APPROVE'), async (req: AuthRequest, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid session ID.' });
    return;
  }
  try {
    const actor = req.appUser!;
    const [existing] = await db.select().from(cashSessions).where(eq(cashSessions.id, id)).limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Cash session not found.' });
      return;
    }
    if (existing.status !== 'closed') {
      res.status(409).json({ error: 'Only closed sessions can be marked reviewed.' });
      return;
    }
    const [updated] = await db
      .update(cashSessions)
      .set({
        status: 'reviewed',
        reviewedBy: actor.id,
        reviewedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(cashSessions.id, id))
      .returning();

    await writeAudit(db, {
      actorId: actor.id,
      actorName: actor.fullName,
      action: 'cash_session.reviewed',
      entityType: 'cash_session',
      entityId: updated.id,
      summary: `Reviewed cash closing ${updated.sessionNo}`,
    });
    res.json({ session: updated });
  } catch (error) {
    sendError(res, error, 500, 'Failed to review cash session.');
  }
});

// Sales list
salesRouter.get('/sales', requirePerm('sales_returns', 'VIEW'), async (req: AuthRequest, res) => {
  try {
    const user = req.appUser!;
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const rows = await db
      .select({
        id: sales.id,
        receiptNo: sales.receiptNo,
        userId: sales.userId,
        cashierName: users.fullName,
        soldAt: sales.soldAt,
        subtotal: sales.subtotal,
        discountTotal: sales.discountTotal,
        taxRate: sales.taxRate,
        taxTotal: sales.taxTotal,
        total: sales.total,
        status: sales.status,
      })
      .from(sales)
      .innerJoin(users, eq(sales.userId, users.id))
      .orderBy(desc(sales.soldAt))
      .limit(100);

    const visible = rows.filter((r) => {
      if (user.roleName === 'Cashier' && r.userId !== user.id) return false;
      if (q && !`${r.receiptNo} ${r.cashierName}`.toLowerCase().includes(q)) return false;
      return true;
    });

    const saleIds = visible.map((v) => v.id);
    const payRows =
      saleIds.length > 0
        ? await db.select().from(payments).where(inArray(payments.saleId, saleIds))
        : [];

    const mapped = visible.map((s) => ({
      ...s,
      subtotal: Number(s.subtotal),
      discountTotal: Number(s.discountTotal),
      taxRate: Number(s.taxRate),
      taxTotal: Number(s.taxTotal),
      total: Number(s.total),
      payments: payRows
        .filter((p) => p.saleId === s.id)
        .map((p) => ({ method: p.method, amount: Number(p.amount), reference: p.reference })),
    }));

    res.json({ sales: mapped });
  } catch (error) {
    sendError(res, error, 500, 'Failed to load sales history.');
  }
});

// Sale detail (for receipt reprint & return processing)
salesRouter.get('/sales/:id', requirePerm('sales_returns', 'VIEW'), async (req: AuthRequest, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid sale ID.' });
    return;
  }
  try {
    const canSeeCost = hasPermission(req.appUser!.roleName, 'reports_profit', 'VIEW');
    const [sale] = await db
      .select({
        id: sales.id,
        receiptNo: sales.receiptNo,
        userId: sales.userId,
        cashierName: users.fullName,
        soldAt: sales.soldAt,
        subtotal: sales.subtotal,
        discountTotal: sales.discountTotal,
        taxRate: sales.taxRate,
        taxTotal: sales.taxTotal,
        total: sales.total,
        status: sales.status,
      })
      .from(sales)
      .innerJoin(users, eq(sales.userId, users.id))
      .where(eq(sales.id, id))
      .limit(1);

    if (!sale) {
      res.status(404).json({ error: 'Sale not found.' });
      return;
    }

    const [items, payRows, saleReturns] = await Promise.all([
      db
        .select({
          id: saleItems.id,
          productId: saleItems.productId,
          code: products.code,
          name: products.name,
          unit: products.unit,
          quantity: saleItems.quantity,
          returnedQty: saleItems.returnedQty,
          unitPrice: saleItems.unitPrice,
          unitCost: saleItems.unitCost,
          discount: saleItems.discount,
          tax: saleItems.tax,
        })
        .from(saleItems)
        .innerJoin(products, eq(saleItems.productId, products.id))
        .where(eq(saleItems.saleId, id)),
      db.select().from(payments).where(eq(payments.saleId, id)),
      db.select().from(returns).where(eq(returns.saleId, id)).orderBy(desc(returns.returnedAt)),
    ]);

    res.json({
      sale: {
        ...sale,
        subtotal: Number(sale.subtotal),
        discountTotal: Number(sale.discountTotal),
        taxRate: Number(sale.taxRate),
        taxTotal: Number(sale.taxTotal),
        total: Number(sale.total),
      },
      items: items.map((i) => ({
        ...i,
        quantity: Number(i.quantity),
        returnedQty: Number(i.returnedQty),
        unitPrice: Number(i.unitPrice),
        unitCost: canSeeCost ? Number(i.unitCost) : null,
        discount: Number(i.discount),
        tax: Number(i.tax),
      })),
      payments: payRows.map((p) => ({ ...p, amount: Number(p.amount) })),
      returns: saleReturns.map((r) => ({ ...r, refundTotal: Number(r.refundTotal) })),
    });
  } catch (error) {
    sendError(res, error, 500, 'Failed to load sale receipt.');
  }
});

// Create atomic Sale (FR-SAL-001..005, BR-01, BR-05, BR-08, BR-12)
const createSaleSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(64),
  items: z
    .array(
      z.object({
        productId: z.number().int().positive(),
        quantity: z.number().positive(),
        discount: z.number().min(0).default(0),
      }),
    )
    .min(1),
  cartDiscount: z.number().min(0).default(0),
  paymentMethod: z.enum(['cash', 'card', 'bank_transfer', 'mobile_money', 'credit']),
  amountPaid: z.number().min(0),
  paymentReference: z.string().trim().max(60).optional(),
  overrideNegativeStock: z.boolean().optional(),
});

salesRouter.post('/sales', requirePerm('sales_returns', 'EDIT'), async (req: AuthRequest, res) => {
  const parsed = createSaleSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid sale payload.' });
    return;
  }
  try {
    const actor = req.appUser!;
    const settings = await getSettings();

    // Idempotency check (BR-12 / FR-SAL-005)
    const duplicate = await db
      .select()
      .from(sales)
      .where(eq(sales.idempotencyKey, parsed.data.idempotencyKey))
      .limit(1);
    if (duplicate.length > 0) {
      res.json({ sale: duplicate[0], duplicate: true });
      return;
    }

    const result = await db.transaction(async (tx) => {
      // Load authoritative server product prices & lock rows
      const productIds = [...new Set(parsed.data.items.map((i) => i.productId))];
      const prodRows = await tx
        .select()
        .from(products)
        .where(inArray(products.id, productIds));
      const prodMap = new Map(prodRows.map((p) => [p.id, p]));

      const calcInputs = [];
      for (const item of parsed.data.items) {
        const prod = prodMap.get(item.productId);
        if (!prod || prod.status !== 'active') {
          throw Object.assign(new Error('One or more products are unavailable or inactive.'), { status: 400 });
        }
        // BR-01: Negative stock check
        const balance = await getProductStockBalance(tx, prod.id);
        const canOverride =
          parsed.data.overrideNegativeStock &&
          settings.allowNegativeStockOverride &&
          (actor.roleName === 'Manager' || actor.roleName === 'Administrator');
        if (balance < item.quantity && !canOverride) {
          throw Object.assign(
            new Error(`Insufficient stock for ${prod.name}: ${balance} available, ${item.quantity} requested.`),
            { status: 409 },
          );
        }
        calcInputs.push({
          quantity: item.quantity,
          unitPrice: Number(prod.sellingPrice),
          discount: item.discount,
        });
      }

      const totals = calculateSaleTotals(calcInputs, settings.taxRate, parsed.data.cartDiscount);

      // BR-05: Discount threshold authorization
      const discCheck = validateDiscountApproval(
        totals.effectiveDiscountPct,
        settings.maxCashierDiscountPct,
        actor.roleName,
        false,
      );
      if (!discCheck.allowed) {
        throw Object.assign(
          new Error(
            `Discount (${totals.effectiveDiscountPct.toFixed(1)}%) exceeds cashier limit (${settings.maxCashierDiscountPct}%). Manager approval required.`,
          ),
          { status: 403 },
        );
      }

      // BR-08: Payment sufficiency
      const allowCredit = parsed.data.paymentMethod === 'credit' && settings.allowCreditSales;
      if (parsed.data.paymentMethod === 'credit' && !settings.allowCreditSales) {
        throw Object.assign(new Error('Credit sales are disabled in business rules settings.'), { status: 400 });
      }
      const payCheck = validatePaymentSufficiency(totals.total, parsed.data.amountPaid, allowCredit);
      if (!payCheck.valid) {
        throw Object.assign(new Error(payCheck.message ?? 'Insufficient payment.'), { status: 400 });
      }

      // Link to actor's open cash session if any
      const [openSession] = await tx
        .select({ id: cashSessions.id })
        .from(cashSessions)
        .where(and(eq(cashSessions.userId, actor.id), eq(cashSessions.status, 'open')))
        .limit(1);

      const receiptNo = await nextDocNumber(tx, 'R', 1);
      const [saleRow] = await tx
        .insert(sales)
        .values({
          receiptNo,
          userId: actor.id,
          cashSessionId: openSession?.id ?? null,
          subtotal: totals.subtotal.toFixed(2),
          discountTotal: totals.discountTotal.toFixed(2),
          discountApprovedBy: discCheck.needsApproval ? actor.id : null,
          taxRate: settings.taxRate.toFixed(4),
          taxTotal: totals.taxTotal.toFixed(2),
          total: totals.total.toFixed(2),
          status: 'completed',
          idempotencyKey: parsed.data.idempotencyKey,
        })
        .returning();

      for (let i = 0; i < parsed.data.items.length; i++) {
        const item = parsed.data.items[i];
        const prod = prodMap.get(item.productId)!;
        const lineCalc = totals.lines[i];
        const [si] = await tx
          .insert(saleItems)
          .values({
            saleId: saleRow.id,
            productId: prod.id,
            quantity: item.quantity.toFixed(3),
            returnedQty: '0.000',
            unitPrice: prod.sellingPrice,
            unitCost: prod.costPrice,
            discount: lineCalc.discount.toFixed(2),
            tax: lineCalc.tax.toFixed(2),
          })
          .returning();

        // Immutable stock movement deduction (FR-SAL-005 / FR-INV-002)
        await tx.insert(stockMovements).values({
          productId: prod.id,
          userId: actor.id,
          type: 'sale',
          quantity: (-item.quantity).toFixed(3),
          unitCost: prod.costPrice,
          sourceType: 'SALE',
          sourceLineId: si.id,
          reason: `POS sale ${receiptNo}`,
        });
      }

      // Record net payment (for cash, store tendered capped to total due so cash drawer matches net received)
      const recordedAmount = parsed.data.paymentMethod === 'cash'
        ? Math.min(parsed.data.amountPaid, totals.total)
        : parsed.data.amountPaid;

      await tx.insert(payments).values({
        saleId: saleRow.id,
        method: parsed.data.paymentMethod,
        amount: roundMoney(recordedAmount).toFixed(2),
        reference: parsed.data.paymentReference || null,
      });

      await writeAudit(tx, {
        actorId: actor.id,
        actorName: actor.fullName,
        action: 'sale.completed',
        entityType: 'sale',
        entityId: saleRow.id,
        summary: `Completed ${receiptNo} (${parsed.data.items.length} line(s), total ${totals.total.toFixed(2)}, ${parsed.data.paymentMethod})`,
      });

      return { sale: saleRow, changeDue: payCheck.changeDue };
    });

    res.status(201).json({
      sale: {
        ...result.sale,
        subtotal: Number(result.sale.subtotal),
        discountTotal: Number(result.sale.discountTotal),
        taxTotal: Number(result.sale.taxTotal),
        total: Number(result.sale.total),
      },
      changeDue: result.changeDue,
      duplicate: false,
    });
  } catch (error) {
    const status = (error as { status?: number })?.status ?? 500;
    sendError(res, error, status, 'Failed to complete sale.');
  }
});

// Returns & Refunds (FR-SAL-006, BR-03, BR-07)
const createReturnSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(64),
  saleId: z.number().int().positive(),
  reason: z.string().trim().min(3).max(250),
  refundMethod: z.enum(['cash', 'card', 'bank_transfer', 'mobile_money']),
  items: z
    .array(
      z.object({
        saleItemId: z.number().int().positive(),
        quantity: z.number().positive(),
        disposition: z.enum(['restock', 'damaged', 'supplier_return']),
      }),
    )
    .min(1),
});

salesRouter.post('/returns', requirePerm('sales_returns', 'EDIT'), async (req: AuthRequest, res) => {
  const parsed = createReturnSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid return request.' });
    return;
  }
  try {
    const actor = req.appUser!;
    const settings = await getSettings();

    const dup = await db
      .select()
      .from(returns)
      .where(eq(returns.idempotencyKey, parsed.data.idempotencyKey))
      .limit(1);
    if (dup.length > 0) {
      res.json({ returnRecord: dup[0], duplicate: true });
      return;
    }

    const ret = await db.transaction(async (tx) => {
      const [sale] = await tx.select().from(sales).where(eq(sales.id, parsed.data.saleId)).limit(1);
      if (!sale) throw Object.assign(new Error('Original sale not found.'), { status: 404 });

      const ageDays = (Date.now() - new Date(sale.soldAt).getTime()) / 86400_000;
      if (ageDays > settings.returnWindowDays && actor.roleName !== 'Manager' && actor.roleName !== 'Administrator') {
        throw Object.assign(
          new Error(`Return window (${settings.returnWindowDays} days) exceeded. Manager authorization required.`),
          { status: 403 },
        );
      }

      const saleItemRows = await tx.select().from(saleItems).where(eq(saleItems.saleId, sale.id));
      const itemMap = new Map(saleItemRows.map((si) => [si.id, si]));

      let refundTotal = 0;
      const prepared: Array<{
        si: typeof saleItemRows[number];
        qty: number;
        refundAmount: number;
        disposition: 'restock' | 'damaged' | 'supplier_return';
      }> = [];

      for (const reqItem of parsed.data.items) {
        const si = itemMap.get(reqItem.saleItemId);
        if (!si) throw Object.assign(new Error('Sale line not found on original receipt.'), { status: 400 });
        const check = validateReturnQty(Number(si.quantity), Number(si.returnedQty), reqItem.quantity);
        if (!check.valid) throw Object.assign(new Error(check.message ?? 'Invalid return quantity.'), { status: 400 });

        const lineQty = Number(si.quantity);
        const lineNet = Number(si.unitPrice) * lineQty - Number(si.discount) + Number(si.tax);
        const unitRefund = lineQty > 0 ? lineNet / lineQty : Number(si.unitPrice);
        const refundAmount = roundMoney(unitRefund * reqItem.quantity);
        refundTotal = roundMoney(refundTotal + refundAmount);
        prepared.push({ si, qty: reqItem.quantity, refundAmount, disposition: reqItem.disposition });
      }

      const returnNo = await nextDocNumber(tx, 'RET', 1);
      const [retRow] = await tx
        .insert(returns)
        .values({
          returnNo,
          saleId: sale.id,
          userId: actor.id,
          authorizedBy: actor.roleName === 'Manager' || actor.roleName === 'Administrator' ? actor.id : null,
          reason: parsed.data.reason,
          refundTotal: refundTotal.toFixed(2),
          refundMethod: parsed.data.refundMethod,
          idempotencyKey: parsed.data.idempotencyKey,
        })
        .returning();

      for (const p of prepared) {
        const [ri] = await tx
          .insert(returnItems)
          .values({
            returnId: retRow.id,
            saleItemId: p.si.id,
            productId: p.si.productId,
            quantity: p.qty.toFixed(3),
            refundAmount: p.refundAmount.toFixed(2),
            disposition: p.disposition,
          })
          .returning();

        await tx
          .update(saleItems)
          .set({
            returnedQty: (Number(p.si.returnedQty) + p.qty).toFixed(3),
            updatedAt: new Date(),
          })
          .where(eq(saleItems.id, p.si.id));

        // Only restocked saleable units return to available stock!
        if (p.disposition === 'restock') {
          await tx.insert(stockMovements).values({
            productId: p.si.productId,
            userId: actor.id,
            type: 'return',
            quantity: p.qty.toFixed(3),
            unitCost: p.si.unitCost,
            sourceType: 'RETURN',
            sourceLineId: ri.id,
            reason: `Restocked from ${returnNo} (${sale.receiptNo})`,
          });
        }
      }

      // Record negative payment reversal (BR-03)
      await tx.insert(payments).values({
        saleId: sale.id,
        method: parsed.data.refundMethod,
        amount: (-refundTotal).toFixed(2),
        reference: returnNo,
      });

      // Recompute sale status
      const updatedItems = await tx.select().from(saleItems).where(eq(saleItems.saleId, sale.id));
      const fullyReturned = updatedItems.every((i) => Number(i.returnedQty) >= Number(i.quantity) - 0.0001);
      await tx
        .update(sales)
        .set({ status: fullyReturned ? 'returned' : 'part_returned', updatedAt: new Date() })
        .where(eq(sales.id, sale.id));

      await writeAudit(tx, {
        actorId: actor.id,
        actorName: actor.fullName,
        action: 'return.processed',
        entityType: 'return',
        entityId: retRow.id,
        summary: `Processed ${returnNo} against ${sale.receiptNo} (refund ${refundTotal.toFixed(2)})`,
      });

      return retRow;
    });

    res.status(201).json({ returnRecord: { ...ret, refundTotal: Number(ret.refundTotal) } });
  } catch (error) {
    const status = (error as { status?: number })?.status ?? 500;
    sendError(res, error, status, 'Failed to process return.');
  }
});
