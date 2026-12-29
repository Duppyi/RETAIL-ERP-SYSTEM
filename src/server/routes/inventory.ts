import { Router } from 'express';
import { desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  categories,
  products,
  stockCountLines,
  stockCounts,
  stockMovements,
  users,
} from '../../db/schema.ts';
import {
  getProductStockBalance,
  getStockBalanceMap,
  nextDocNumber,
  writeAudit,
} from '../../db/helpers.ts';
import { type AuthRequest } from '../../middleware/auth.ts';
import { parsePositiveInt, requirePerm, sendError } from '../context.ts';
import {
  canApproveOwnWork,
  hasPermission,
  isLowStock,
  roundMoney,
  roundQty,
} from '../../lib/erp-rules.ts';

export const inventoryRouter = Router();

// Derived balances from immutable stock_movements ledger
inventoryRouter.get('/inventory/balances', async (req: AuthRequest, res) => {
  try {
    const canSeeCost = hasPermission(req.appUser!.roleName, 'reports_profit', 'VIEW');
    const [prodRows, balanceMap] = await Promise.all([
      db
        .select({
          id: products.id,
          code: products.code,
          name: products.name,
          categoryName: categories.name,
          unit: products.unit,
          costPrice: products.costPrice,
          sellingPrice: products.sellingPrice,
          reorderLevel: products.reorderLevel,
          status: products.status,
        })
        .from(products)
        .innerJoin(categories, eq(products.categoryId, categories.id))
        .orderBy(products.name),
      getStockBalanceMap(),
    ]);

    const balances = prodRows.map((p) => {
      const balance = roundQty(balanceMap.get(p.id) ?? 0);
      const reorderLevel = Number(p.reorderLevel);
      const costPrice = Number(p.costPrice);
      return {
        id: p.id,
        code: p.code,
        name: p.name,
        categoryName: p.categoryName,
        unit: p.unit,
        balance,
        reorderLevel,
        lowStock: p.status === 'active' && isLowStock(balance, reorderLevel),
        costPrice: canSeeCost ? costPrice : null,
        stockValue: canSeeCost ? roundMoney(Math.max(0, balance) * costPrice) : null,
        status: p.status,
      };
    });

    res.json({ balances, canSeeCost });
  } catch (error) {
    sendError(res, error, 500, 'Failed to load stock balances.');
  }
});

// Stock movements ledger
inventoryRouter.get('/inventory/movements', async (req: AuthRequest, res) => {
  try {
    const productId = req.query.productId ? parsePositiveInt(req.query.productId) : null;
    const type = typeof req.query.type === 'string' ? req.query.type.trim() : '';

    const rows = await db
      .select({
        id: stockMovements.id,
        productId: stockMovements.productId,
        productCode: products.code,
        productName: products.name,
        unit: products.unit,
        actorName: users.fullName,
        type: stockMovements.type,
        quantity: stockMovements.quantity,
        sourceType: stockMovements.sourceType,
        sourceLineId: stockMovements.sourceLineId,
        reason: stockMovements.reason,
        movedAt: stockMovements.movedAt,
      })
      .from(stockMovements)
      .innerJoin(products, eq(stockMovements.productId, products.id))
      .innerJoin(users, eq(stockMovements.userId, users.id))
      .orderBy(desc(stockMovements.movedAt), desc(stockMovements.id))
      .limit(200);

    const filtered = rows
      .filter((r) => {
        if (productId && r.productId !== productId) return false;
        if (type && r.type !== type) return false;
        return true;
      })
      .map((r) => ({ ...r, quantity: Number(r.quantity) }));

    res.json({ movements: filtered });
  } catch (error) {
    sendError(res, error, 500, 'Failed to load stock movements.');
  }
});

// Stock Counts (FR-INV-003 / UC-06)
inventoryRouter.get('/inventory/counts', requirePerm('stock_counts', 'VIEW'), async (_req, res) => {
  try {
    const counts = await db
      .select({
        id: stockCounts.id,
        countNo: stockCounts.countNo,
        createdBy: stockCounts.createdBy,
        createdByName: users.fullName,
        approvedBy: stockCounts.approvedBy,
        approvedAt: stockCounts.approvedAt,
        status: stockCounts.status,
        notes: stockCounts.notes,
        decisionReason: stockCounts.decisionReason,
        createdAt: stockCounts.createdAt,
      })
      .from(stockCounts)
      .innerJoin(users, eq(stockCounts.createdBy, users.id))
      .orderBy(desc(stockCounts.createdAt));

    const ids = counts.map((c) => c.id);
    const lines =
      ids.length > 0
        ? await db
            .select({
              id: stockCountLines.id,
              countId: stockCountLines.countId,
              productId: stockCountLines.productId,
              productCode: products.code,
              productName: products.name,
              unit: products.unit,
              systemQty: stockCountLines.systemQty,
              countedQty: stockCountLines.countedQty,
              varianceQty: stockCountLines.varianceQty,
              reason: stockCountLines.reason,
            })
            .from(stockCountLines)
            .innerJoin(products, eq(stockCountLines.productId, products.id))
            .where(inArray(stockCountLines.countId, ids))
        : [];

    res.json({
      counts: counts.map((c) => ({
        ...c,
        lines: lines
          .filter((l) => l.countId === c.id)
          .map((l) => ({
            ...l,
            systemQty: Number(l.systemQty),
            countedQty: Number(l.countedQty),
            varianceQty: Number(l.varianceQty),
          })),
      })),
    });
  } catch (error) {
    sendError(res, error, 500, 'Failed to load stock counts.');
  }
});

const createCountSchema = z.object({
  notes: z.string().trim().max(300).optional(),
  lines: z
    .array(
      z.object({
        productId: z.number().int().positive(),
        countedQty: z.number().min(0),
        reason: z.string().trim().max(200).optional(),
      }),
    )
    .min(1),
});

inventoryRouter.post('/inventory/counts', requirePerm('stock_counts', 'EDIT'), async (req: AuthRequest, res) => {
  const parsed = createCountSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid stock count payload.' });
    return;
  }
  try {
    const actor = req.appUser!;
    const created = await db.transaction(async (tx) => {
      const countNo = await nextDocNumber(tx, 'SC', 1);
      const [sc] = await tx
        .insert(stockCounts)
        .values({
          countNo,
          createdBy: actor.id,
          status: 'submitted',
          notes: parsed.data.notes || null,
        })
        .returning();

      for (const line of parsed.data.lines) {
        const systemQty = await getProductStockBalance(tx, line.productId);
        const varianceQty = roundQty(line.countedQty - systemQty);
        if (Math.abs(varianceQty) > 0.0001 && (!line.reason || !line.reason.trim())) {
          throw Object.assign(
            new Error('A reason is required for every product with a non-zero count variance.'),
            { status: 400 },
          );
        }
        await tx.insert(stockCountLines).values({
          countId: sc.id,
          productId: line.productId,
          systemQty: systemQty.toFixed(3),
          countedQty: line.countedQty.toFixed(3),
          varianceQty: varianceQty.toFixed(3),
          reason: line.reason?.trim() || null,
        });
      }

      await writeAudit(tx, {
        actorId: actor.id,
        actorName: actor.fullName,
        action: 'count.submitted',
        entityType: 'stock_count',
        entityId: sc.id,
        summary: `Submitted stock count ${countNo} (${parsed.data.lines.length} product line(s))`,
      });
      return sc;
    });

    res.status(201).json({ count: created });
  } catch (error) {
    const status = (error as { status?: number })?.status ?? 500;
    sendError(res, error, status, 'Failed to submit stock count.');
  }
});

// Approve or reject stock count (BR-04 separation of duties!)
inventoryRouter.post('/inventory/counts/:id/decision', requirePerm('stock_counts', 'APPROVE'), async (req: AuthRequest, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid count ID.' });
    return;
  }
  const parsed = z
    .object({
      decision: z.enum(['approve', 'reject']),
      reason: z.string().trim().max(250).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid decision payload.' });
    return;
  }
  try {
    const actor = req.appUser!;
    const updated = await db.transaction(async (tx) => {
      const [sc] = await tx.select().from(stockCounts).where(eq(stockCounts.id, id)).limit(1);
      if (!sc) throw Object.assign(new Error('Stock count not found.'), { status: 404 });
      if (sc.status !== 'submitted') {
        throw Object.assign(new Error('Only submitted stock counts can be decided.'), { status: 409 });
      }
      if (!canApproveOwnWork(sc.createdBy, actor.id)) {
        throw Object.assign(
          new Error('Separation of duties (BR-04): you cannot approve or reject your own stock count.'),
          { status: 403 },
        );
      }
      if (parsed.data.decision === 'reject' && (!parsed.data.reason || !parsed.data.reason.trim())) {
        throw Object.assign(new Error('A reason is required when rejecting a stock count.'), { status: 400 });
      }

      const newStatus = parsed.data.decision === 'approve' ? 'approved' : 'rejected';
      const [row] = await tx
        .update(stockCounts)
        .set({
          status: newStatus,
          approvedBy: actor.id,
          approvedAt: new Date(),
          decisionReason: parsed.data.reason?.trim() || null,
          updatedAt: new Date(),
        })
        .where(eq(stockCounts.id, id))
        .returning();

      if (newStatus === 'approved') {
        const lines = await tx.select().from(stockCountLines).where(eq(stockCountLines.countId, sc.id));
        for (const l of lines) {
          const variance = Number(l.varianceQty);
          if (Math.abs(variance) > 0.0001) {
            const [prod] = await tx.select().from(products).where(eq(products.id, l.productId)).limit(1);
            await tx.insert(stockMovements).values({
              productId: l.productId,
              userId: actor.id,
              type: 'adjustment',
              quantity: variance.toFixed(3),
              unitCost: prod?.costPrice ?? '0.0000',
              sourceType: 'COUNT',
              sourceLineId: l.id,
              reason: l.reason || `Approved adjustment from ${sc.countNo}`,
            });
          }
        }
      }

      await writeAudit(tx, {
        actorId: actor.id,
        actorName: actor.fullName,
        action: newStatus === 'approved' ? 'count.approved' : 'count.rejected',
        entityType: 'stock_count',
        entityId: sc.id,
        summary: `${newStatus === 'approved' ? 'Approved' : 'Rejected'} ${sc.countNo}`,
      });
      return row;
    });

    res.json({ count: updated });
  } catch (error) {
    const status = (error as { status?: number })?.status ?? 500;
    sendError(res, error, status, 'Failed to process stock count decision.');
  }
});
