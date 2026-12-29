import { Router } from 'express';
import { desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  goodsReceivedNotes,
  products,
  purchaseOrderItems,
  purchaseOrders,
  purchaseRequestItems,
  purchaseRequests,
  receivedItems,
  stockMovements,
  suppliers,
  users,
} from '../../db/schema.ts';
import { nextDocNumber, writeAudit } from '../../db/helpers.ts';
import { type AuthRequest } from '../../middleware/auth.ts';
import { parsePositiveInt, requirePerm, sendError } from '../context.ts';
import {
  canApproveOwnWork,
  canTransitionPoStatus,
  computeOutstandingQty,
  computePoStatusAfterReceipt,
  roundMoney,
  validateGrnLine,
  type PoStatus,
} from '../../lib/erp-rules.ts';

export const procurementRouter = Router();

// --- Purchase Requests ---
procurementRouter.get('/purchase-requests', requirePerm('purchase_requests', 'VIEW'), async (_req, res) => {
  try {
    const [prRows, userRows, supRows] = await Promise.all([
      db.select().from(purchaseRequests).orderBy(desc(purchaseRequests.createdAt)),
      db.select({ id: users.id, fullName: users.fullName }).from(users),
      db.select({ id: suppliers.id, name: suppliers.name }).from(suppliers),
    ]);
    const uMap = new Map(userRows.map((u) => [u.id, u.fullName]));
    const sMap = new Map(supRows.map((s) => [s.id, s.name]));

    const prIds = prRows.map((p) => p.id);
    const itemRows =
      prIds.length > 0
        ? await db
            .select({
              id: purchaseRequestItems.id,
              prId: purchaseRequestItems.prId,
              productId: purchaseRequestItems.productId,
              productCode: products.code,
              productName: products.name,
              unit: products.unit,
              requestedQty: purchaseRequestItems.requestedQty,
              estimatedUnitPrice: purchaseRequestItems.estimatedUnitPrice,
            })
            .from(purchaseRequestItems)
            .innerJoin(products, eq(purchaseRequestItems.productId, products.id))
            .where(inArray(purchaseRequestItems.prId, prIds))
        : [];

    res.json({
      purchaseRequests: prRows.map((pr) => ({
        ...pr,
        requestedByName: uMap.get(pr.requestedBy) ?? 'Unknown',
        decisionByName: pr.decisionBy ? uMap.get(pr.decisionBy) ?? 'Unknown' : null,
        supplierName: pr.supplierId ? sMap.get(pr.supplierId) ?? null : null,
        items: itemRows
          .filter((i) => i.prId === pr.id)
          .map((i) => ({
            ...i,
            requestedQty: Number(i.requestedQty),
            estimatedUnitPrice: Number(i.estimatedUnitPrice),
          })),
      })),
    });
  } catch (error) {
    sendError(res, error, 500, 'Failed to load purchase requests.');
  }
});

const createPrSchema = z.object({
  supplierId: z.number().int().positive().optional().nullable(),
  notes: z.string().trim().max(400).optional(),
  items: z
    .array(
      z.object({
        productId: z.number().int().positive(),
        requestedQty: z.number().positive(),
      }),
    )
    .min(1),
});

procurementRouter.post('/purchase-requests', requirePerm('purchase_requests', 'EDIT'), async (req: AuthRequest, res) => {
  const parsed = createPrSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid purchase request.' });
    return;
  }
  try {
    const actor = req.appUser!;
    const created = await db.transaction(async (tx) => {
      if (parsed.data.supplierId) {
        const [sup] = await tx.select().from(suppliers).where(eq(suppliers.id, parsed.data.supplierId)).limit(1);
        if (!sup || sup.status !== 'active') {
          throw Object.assign(new Error('Selected supplier is inactive or does not exist.'), { status: 400 });
        }
      }
      const prNo = await nextDocNumber(tx, 'PR', 1);
      const [pr] = await tx
        .insert(purchaseRequests)
        .values({
          prNo,
          requestedBy: actor.id,
          supplierId: parsed.data.supplierId ?? null,
          status: 'submitted',
          notes: parsed.data.notes || null,
        })
        .returning();

      const prodIds = [...new Set(parsed.data.items.map((i) => i.productId))];
      const prods = await tx.select().from(products).where(inArray(products.id, prodIds));
      const pMap = new Map(prods.map((p) => [p.id, p]));

      for (const item of parsed.data.items) {
        const prod = pMap.get(item.productId);
        if (!prod) throw Object.assign(new Error('Product not found.'), { status: 400 });
        await tx.insert(purchaseRequestItems).values({
          prId: pr.id,
          productId: prod.id,
          requestedQty: item.requestedQty.toFixed(3),
          estimatedUnitPrice: prod.costPrice,
        });
      }

      await writeAudit(tx, {
        actorId: actor.id,
        actorName: actor.fullName,
        action: 'pr.submitted',
        entityType: 'purchase_request',
        entityId: pr.id,
        summary: `Submitted ${prNo} (${parsed.data.items.length} item(s))`,
      });
      return pr;
    });
    res.status(201).json({ purchaseRequest: created });
  } catch (error) {
    const status = (error as { status?: number })?.status ?? 500;
    sendError(res, error, status, 'Failed to submit purchase request.');
  }
});

procurementRouter.post(
  '/purchase-requests/:id/decision',
  requirePerm('purchase_requests', 'APPROVE'),
  async (req: AuthRequest, res) => {
    const id = parsePositiveInt(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid request ID.' });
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
      const [pr] = await db.select().from(purchaseRequests).where(eq(purchaseRequests.id, id)).limit(1);
      if (!pr) {
        res.status(404).json({ error: 'Purchase request not found.' });
        return;
      }
      if (pr.status !== 'submitted') {
        res.status(409).json({ error: 'Only submitted purchase requests can be reviewed.' });
        return;
      }
      // BR-04: Separation of duties
      if (!canApproveOwnWork(pr.requestedBy, actor.id)) {
        res.status(403).json({
          error: 'Separation of duties (BR-04): you cannot approve or reject your own purchase request.',
        });
        return;
      }
      if (parsed.data.decision === 'reject' && (!parsed.data.reason || !parsed.data.reason.trim())) {
        res.status(400).json({ error: 'A reason is required when rejecting a purchase request.' });
        return;
      }

      const newStatus = parsed.data.decision === 'approve' ? 'approved' : 'rejected';
      const [updated] = await db
        .update(purchaseRequests)
        .set({
          status: newStatus,
          decisionBy: actor.id,
          decisionAt: new Date(),
          decisionReason: parsed.data.reason?.trim() || null,
          updatedAt: new Date(),
        })
        .where(eq(purchaseRequests.id, id))
        .returning();

      await writeAudit(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        action: newStatus === 'approved' ? 'pr.approved' : 'pr.rejected',
        entityType: 'purchase_request',
        entityId: pr.id,
        summary: `${newStatus === 'approved' ? 'Approved' : 'Rejected'} ${pr.prNo}${parsed.data.reason ? `: ${parsed.data.reason}` : ''}`,
      });

      res.json({ purchaseRequest: updated });
    } catch (error) {
      sendError(res, error, 500, 'Failed to review purchase request.');
    }
  },
);

// --- Purchase Orders ---
procurementRouter.get('/purchase-orders', requirePerm('purchase_orders', 'VIEW'), async (_req, res) => {
  try {
    const [poRows, userRows, supRows] = await Promise.all([
      db.select().from(purchaseOrders).orderBy(desc(purchaseOrders.createdAt)),
      db.select({ id: users.id, fullName: users.fullName }).from(users),
      db.select({ id: suppliers.id, name: suppliers.name }).from(suppliers),
    ]);
    const uMap = new Map(userRows.map((u) => [u.id, u.fullName]));
    const sMap = new Map(supRows.map((s) => [s.id, s.name]));

    const poIds = poRows.map((p) => p.id);
    const items =
      poIds.length > 0
        ? await db
            .select({
              id: purchaseOrderItems.id,
              poId: purchaseOrderItems.poId,
              productId: purchaseOrderItems.productId,
              productCode: products.code,
              productName: products.name,
              unit: products.unit,
              orderedQty: purchaseOrderItems.orderedQty,
              acceptedQty: purchaseOrderItems.acceptedQty,
              cancelledQty: purchaseOrderItems.cancelledQty,
              unitPrice: purchaseOrderItems.unitPrice,
            })
            .from(purchaseOrderItems)
            .innerJoin(products, eq(purchaseOrderItems.productId, products.id))
            .where(inArray(purchaseOrderItems.poId, poIds))
        : [];

    res.json({
      purchaseOrders: poRows.map((po) => {
        const poItems = items
          .filter((i) => i.poId === po.id)
          .map((i) => {
            const orderedQty = Number(i.orderedQty);
            const acceptedQty = Number(i.acceptedQty);
            const cancelledQty = Number(i.cancelledQty);
            const unitPrice = Number(i.unitPrice);
            return {
              ...i,
              orderedQty,
              acceptedQty,
              cancelledQty,
              outstandingQty: computeOutstandingQty(orderedQty, acceptedQty, cancelledQty),
              unitPrice,
              lineTotal: roundMoney(orderedQty * unitPrice),
            };
          });
        return {
          ...po,
          supplierName: sMap.get(po.supplierId) ?? 'Unknown',
          createdByName: uMap.get(po.createdBy) ?? 'Unknown',
          approvedByName: po.approvedBy ? uMap.get(po.approvedBy) ?? 'Unknown' : null,
          totalAmount: roundMoney(poItems.reduce((s, i) => s + i.lineTotal, 0)),
          items: poItems,
        };
      }),
    });
  } catch (error) {
    sendError(res, error, 500, 'Failed to load purchase orders.');
  }
});

const createPoSchema = z.object({
  supplierId: z.number().int().positive(),
  prId: z.number().int().positive().optional().nullable(),
  expectedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  notes: z.string().trim().max(400).optional(),
  items: z
    .array(
      z.object({
        productId: z.number().int().positive(),
        orderedQty: z.number().positive(),
        unitPrice: z.number().min(0),
      }),
    )
    .min(1),
});

procurementRouter.post('/purchase-orders', requirePerm('purchase_orders', 'EDIT'), async (req: AuthRequest, res) => {
  const parsed = createPoSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid purchase order.' });
    return;
  }
  try {
    const actor = req.appUser!;
    const created = await db.transaction(async (tx) => {
      // FR-SUP-002: Inactive supplier cannot receive new order
      const [sup] = await tx.select().from(suppliers).where(eq(suppliers.id, parsed.data.supplierId)).limit(1);
      if (!sup || sup.status !== 'active') {
        throw Object.assign(new Error('Inactive supplier cannot receive a new purchase order.'), { status: 400 });
      }

      if (parsed.data.prId) {
        const [pr] = await tx.select().from(purchaseRequests).where(eq(purchaseRequests.id, parsed.data.prId)).limit(1);
        if (!pr || pr.status !== 'approved') {
          throw Object.assign(new Error('Purchase order can only be converted from an approved request.'), { status: 400 });
        }
        await tx
          .update(purchaseRequests)
          .set({ status: 'ordered', updatedAt: new Date() })
          .where(eq(purchaseRequests.id, pr.id));
      }

      const poNo = await nextDocNumber(tx, 'PO', 1);
      const today = new Date().toISOString().slice(0, 10);
      const [po] = await tx
        .insert(purchaseOrders)
        .values({
          poNo,
          prId: parsed.data.prId ?? null,
          supplierId: sup.id,
          createdBy: actor.id,
          orderDate: today,
          expectedDate: parsed.data.expectedDate || null,
          status: 'draft',
          notes: parsed.data.notes || null,
        })
        .returning();

      for (const item of parsed.data.items) {
        await tx.insert(purchaseOrderItems).values({
          poId: po.id,
          productId: item.productId,
          orderedQty: item.orderedQty.toFixed(3),
          acceptedQty: '0.000',
          cancelledQty: '0.000',
          unitPrice: item.unitPrice.toFixed(4),
        });
      }

      await writeAudit(tx, {
        actorId: actor.id,
        actorName: actor.fullName,
        action: 'po.created',
        entityType: 'purchase_order',
        entityId: po.id,
        summary: `Created draft ${poNo} for ${sup.name} (${parsed.data.items.length} line(s))`,
      });
      return po;
    });

    res.status(201).json({ purchaseOrder: created });
  } catch (error) {
    const status = (error as { status?: number })?.status ?? 500;
    sendError(res, error, status, 'Failed to create purchase order.');
  }
});

procurementRouter.post('/purchase-orders/:id/approve', requirePerm('purchase_orders', 'APPROVE'), async (req: AuthRequest, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid purchase order ID.' });
    return;
  }
  try {
    const actor = req.appUser!;
    const [po] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, id)).limit(1);
    if (!po) {
      res.status(404).json({ error: 'Purchase order not found.' });
      return;
    }
    if (!canTransitionPoStatus(po.status as PoStatus, 'approved')) {
      res.status(409).json({ error: `Cannot approve order in status '${po.status}'.` });
      return;
    }
    if (!canApproveOwnWork(po.createdBy, actor.id)) {
      res.status(403).json({
        error: 'Separation of duties (BR-04): you cannot approve a purchase order you created.',
      });
      return;
    }
    const [updated] = await db
      .update(purchaseOrders)
      .set({
        status: 'approved',
        approvedBy: actor.id,
        approvedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(purchaseOrders.id, id))
      .returning();

    await writeAudit(db, {
      actorId: actor.id,
      actorName: actor.fullName,
      action: 'po.approved',
      entityType: 'purchase_order',
      entityId: po.id,
      summary: `Approved ${po.poNo} for supplier receiving`,
    });

    res.json({ purchaseOrder: updated });
  } catch (error) {
    sendError(res, error, 500, 'Failed to approve purchase order.');
  }
});

// Cancel unreceived quantities (FR-PRO-004: received quantities cannot be cancelled)
procurementRouter.post('/purchase-orders/:id/cancel', requirePerm('purchase_orders', 'APPROVE'), async (req: AuthRequest, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid purchase order ID.' });
    return;
  }
  const parsed = z.object({ reason: z.string().trim().min(3).max(250) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'A cancellation reason is required.' });
    return;
  }
  try {
    const actor = req.appUser!;
    const updated = await db.transaction(async (tx) => {
      const [po] = await tx.select().from(purchaseOrders).where(eq(purchaseOrders.id, id)).limit(1);
      if (!po) throw Object.assign(new Error('Purchase order not found.'), { status: 404 });
      if (!canTransitionPoStatus(po.status as PoStatus, 'cancelled')) {
        throw Object.assign(new Error(`Cannot cancel order in status '${po.status}'.`), { status: 409 });
      }
      const lines = await tx.select().from(purchaseOrderItems).where(eq(purchaseOrderItems.poId, po.id));
      let anyAccepted = false;
      for (const l of lines) {
        const accepted = Number(l.acceptedQty);
        const ordered = Number(l.orderedQty);
        if (accepted > 0) anyAccepted = true;
        const remaining = Math.max(0, ordered - accepted);
        await tx
          .update(purchaseOrderItems)
          .set({ cancelledQty: remaining.toFixed(3), updatedAt: new Date() })
          .where(eq(purchaseOrderItems.id, l.id));
      }

      const finalStatus: PoStatus = anyAccepted ? 'completed' : 'cancelled';
      const [row] = await tx
        .update(purchaseOrders)
        .set({
          status: finalStatus,
          cancelReason: parsed.data.reason,
          updatedAt: new Date(),
        })
        .where(eq(purchaseOrders.id, po.id))
        .returning();

      await writeAudit(tx, {
        actorId: actor.id,
        actorName: actor.fullName,
        action: 'po.cancelled',
        entityType: 'purchase_order',
        entityId: po.id,
        summary: `Cancelled remaining unreceived quantities on ${po.poNo}: ${parsed.data.reason}`,
      });
      return row;
    });

    res.json({ purchaseOrder: updated });
  } catch (error) {
    const status = (error as { status?: number })?.status ?? 500;
    sendError(res, error, status, 'Failed to cancel purchase order.');
  }
});

// --- Goods Receiving Notes (GRN) ---
procurementRouter.get('/grns', requirePerm('goods_receiving', 'VIEW'), async (_req, res) => {
  try {
    const [grnRows, poRows, supRows, userRows] = await Promise.all([
      db.select().from(goodsReceivedNotes).orderBy(desc(goodsReceivedNotes.receivedAt)),
      db.select({ id: purchaseOrders.id, poNo: purchaseOrders.poNo, supplierId: purchaseOrders.supplierId }).from(purchaseOrders),
      db.select({ id: suppliers.id, name: suppliers.name }).from(suppliers),
      db.select({ id: users.id, fullName: users.fullName }).from(users),
    ]);
    const poMap = new Map(poRows.map((p) => [p.id, p]));
    const supMap = new Map(supRows.map((s) => [s.id, s.name]));
    const uMap = new Map(userRows.map((u) => [u.id, u.fullName]));

    const grnIds = grnRows.map((g) => g.id);
    const recRows =
      grnIds.length > 0
        ? await db
            .select({
              id: receivedItems.id,
              grnId: receivedItems.grnId,
              poItemId: receivedItems.poItemId,
              productId: receivedItems.productId,
              productCode: products.code,
              productName: products.name,
              unit: products.unit,
              deliveredQty: receivedItems.deliveredQty,
              acceptedQty: receivedItems.acceptedQty,
              rejectedQty: receivedItems.rejectedQty,
              reason: receivedItems.reason,
            })
            .from(receivedItems)
            .innerJoin(products, eq(receivedItems.productId, products.id))
            .where(inArray(receivedItems.grnId, grnIds))
        : [];

    res.json({
      grns: grnRows.map((g) => {
        const po = poMap.get(g.poId);
        return {
          ...g,
          poNo: po?.poNo ?? 'Unknown',
          supplierName: po ? supMap.get(po.supplierId) ?? 'Unknown' : 'Unknown',
          receivedByName: uMap.get(g.receivedBy) ?? 'Unknown',
          items: recRows
            .filter((r) => r.grnId === g.id)
            .map((r) => ({
              ...r,
              deliveredQty: Number(r.deliveredQty),
              acceptedQty: Number(r.acceptedQty),
              rejectedQty: Number(r.rejectedQty),
            })),
        };
      }),
    });
  } catch (error) {
    sendError(res, error, 500, 'Failed to load goods received notes.');
  }
});

const createGrnSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(64),
  poId: z.number().int().positive(),
  notes: z.string().trim().max(400).optional(),
  items: z
    .array(
      z.object({
        poItemId: z.number().int().positive(),
        deliveredQty: z.number().min(0),
        acceptedQty: z.number().min(0),
        rejectedQty: z.number().min(0),
        reason: z.string().trim().max(200).optional(),
      }),
    )
    .min(1),
});

procurementRouter.post('/grns', requirePerm('goods_receiving', 'EDIT'), async (req: AuthRequest, res) => {
  const parsed = createGrnSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid GRN payload.' });
    return;
  }
  try {
    const actor = req.appUser!;
    // Duplicate GRN idempotency guard (FR-GRN-004 / BR-12)
    const dup = await db
      .select()
      .from(goodsReceivedNotes)
      .where(eq(goodsReceivedNotes.idempotencyKey, parsed.data.idempotencyKey))
      .limit(1);
    if (dup.length > 0) {
      res.json({ grn: dup[0], duplicate: true });
      return;
    }

    const result = await db.transaction(async (tx) => {
      const [po] = await tx.select().from(purchaseOrders).where(eq(purchaseOrders.id, parsed.data.poId)).limit(1);
      if (!po) throw Object.assign(new Error('Purchase order not found.'), { status: 404 });
      if (po.status !== 'approved' && po.status !== 'partly_received') {
        throw Object.assign(new Error(`Cannot receive goods for PO in status '${po.status}'.`), { status: 409 });
      }

      const poLines = await tx.select().from(purchaseOrderItems).where(eq(purchaseOrderItems.poId, po.id));
      const lineMap = new Map(poLines.map((l) => [l.id, l]));

      const activeItems = parsed.data.items.filter((i) => i.deliveredQty > 0);
      if (activeItems.length === 0) {
        throw Object.assign(new Error('Enter delivered quantity for at least one line.'), { status: 400 });
      }

      for (const item of activeItems) {
        const poLine = lineMap.get(item.poItemId);
        if (!poLine) throw Object.assign(new Error('PO item not found on this order.'), { status: 400 });
        const outstanding = computeOutstandingQty(
          Number(poLine.orderedQty),
          Number(poLine.acceptedQty),
          Number(poLine.cancelledQty),
        );
        const check = validateGrnLine({
          outstandingQty: outstanding,
          deliveredQty: item.deliveredQty,
          acceptedQty: item.acceptedQty,
          rejectedQty: item.rejectedQty,
          reason: item.reason,
        });
        if (!check.valid) throw Object.assign(new Error(check.message ?? 'Invalid receiving quantities.'), { status: 400 });
      }

      const grnNo = await nextDocNumber(tx, 'GRN', 1);
      const [grn] = await tx
        .insert(goodsReceivedNotes)
        .values({
          grnNo,
          poId: po.id,
          receivedBy: actor.id,
          status: 'posted',
          notes: parsed.data.notes || null,
          idempotencyKey: parsed.data.idempotencyKey,
        })
        .returning();

      let totalAccepted = 0;
      let totalRejected = 0;
      for (const item of activeItems) {
        const poLine = lineMap.get(item.poItemId)!;
        const [ri] = await tx
          .insert(receivedItems)
          .values({
            grnId: grn.id,
            poItemId: poLine.id,
            productId: poLine.productId,
            deliveredQty: item.deliveredQty.toFixed(3),
            acceptedQty: item.acceptedQty.toFixed(3),
            rejectedQty: item.rejectedQty.toFixed(3),
            reason: item.reason?.trim() || null,
          })
          .returning();

        // Update PO line accepted qty
        const newAccepted = Number(poLine.acceptedQty) + item.acceptedQty;
        poLine.acceptedQty = newAccepted.toFixed(3);
        await tx
          .update(purchaseOrderItems)
          .set({ acceptedQty: poLine.acceptedQty, updatedAt: new Date() })
          .where(eq(purchaseOrderItems.id, poLine.id));

        // ONLY accepted units increase available stock (BR-02 / FR-GRN-003)
        if (item.acceptedQty > 0) {
          await tx.insert(stockMovements).values({
            productId: poLine.productId,
            userId: actor.id,
            type: 'receipt',
            quantity: item.acceptedQty.toFixed(3),
            unitCost: poLine.unitPrice,
            sourceType: 'GRN',
            sourceLineId: ri.id,
            reason: `Accepted on ${grnNo} (${po.poNo})`,
          });
        }

        totalAccepted += item.acceptedQty;
        totalRejected += item.rejectedQty;
      }

      const updatedStatus = computePoStatusAfterReceipt(
        poLines.map((l) => ({
          orderedQty: Number(l.orderedQty),
          acceptedQty: Number(l.acceptedQty),
          cancelledQty: Number(l.cancelledQty),
        })),
      );

      await tx
        .update(purchaseOrders)
        .set({ status: updatedStatus, updatedAt: new Date() })
        .where(eq(purchaseOrders.id, po.id));

      await writeAudit(tx, {
        actorId: actor.id,
        actorName: actor.fullName,
        action: 'grn.posted',
        entityType: 'grn',
        entityId: grn.id,
        summary: `Posted ${grnNo} against ${po.poNo} (${totalAccepted} accepted, ${totalRejected} rejected) → PO ${updatedStatus}`,
      });

      return { grn, poStatus: updatedStatus };
    });

    res.status(201).json({ ...result, duplicate: false });
  } catch (error) {
    const status = (error as { status?: number })?.status ?? 500;
    sendError(res, error, status, 'Failed to post goods received note.');
  }
});
