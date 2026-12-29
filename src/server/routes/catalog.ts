import { Router } from 'express';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  categories,
  goodsReceivedNotes,
  products,
  purchaseOrderItems,
  purchaseOrders,
  stockMovements,
  suppliers,
} from '../../db/schema.ts';
import { getStockBalanceMap, writeAudit } from '../../db/helpers.ts';
import { type AuthRequest } from '../../middleware/auth.ts';
import { parsePositiveInt, requirePerm, sendError } from '../context.ts';
import { computeSupplierOtif, hasPermission, isLowStock } from '../../lib/erp-rules.ts';

export const catalogRouter = Router();

// Categories
catalogRouter.get('/categories', requirePerm('products_prices', 'VIEW'), async (_req, res) => {
  try {
    const rows = await db.select().from(categories).orderBy(categories.name);
    res.json({ categories: rows });
  } catch (error) {
    sendError(res, error, 500, 'Failed to load categories.');
  }
});

catalogRouter.post('/categories', requirePerm('products_prices', 'EDIT'), async (req: AuthRequest, res) => {
  const parsed = z.object({ name: z.string().trim().min(2).max(80) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Category name must be 2–80 characters.' });
    return;
  }
  try {
    const [created] = await db.insert(categories).values({ name: parsed.data.name }).returning();
    await writeAudit(db, {
      actorId: req.appUser!.id,
      actorName: req.appUser!.fullName,
      action: 'category.created',
      entityType: 'category',
      entityId: created.id,
      summary: `Created category ${created.name}`,
    });
    res.status(201).json({ category: created });
  } catch (error) {
    sendError(res, error, 500, 'Failed to create category.');
  }
});

// Products
catalogRouter.get('/products', requirePerm('products_prices', 'VIEW'), async (req: AuthRequest, res) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const categoryId = req.query.categoryId ? parsePositiveInt(req.query.categoryId) : null;
    const status = typeof req.query.status === 'string' ? req.query.status : '';
    const canSeeCost = hasPermission(req.appUser!.roleName, 'reports_profit', 'VIEW');

    const [rows, balanceMap] = await Promise.all([
      db
        .select({
          id: products.id,
          categoryId: products.categoryId,
          categoryName: categories.name,
          code: products.code,
          name: products.name,
          unit: products.unit,
          costPrice: products.costPrice,
          sellingPrice: products.sellingPrice,
          reorderLevel: products.reorderLevel,
          status: products.status,
          updatedAt: products.updatedAt,
        })
        .from(products)
        .innerJoin(categories, eq(products.categoryId, categories.id))
        .orderBy(products.name),
      getStockBalanceMap(),
    ]);

    const mapped = rows
      .filter((p) => {
        if (categoryId && p.categoryId !== categoryId) return false;
        if (status && p.status !== status) return false;
        if (q) {
          const hay = `${p.code} ${p.name} ${p.categoryName}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .map((p) => {
        const stockBalance = balanceMap.get(p.id) ?? 0;
        const reorderLevel = Number(p.reorderLevel);
        return {
          id: p.id,
          categoryId: p.categoryId,
          categoryName: p.categoryName,
          code: p.code,
          name: p.name,
          unit: p.unit,
          costPrice: canSeeCost ? Number(p.costPrice) : null,
          sellingPrice: Number(p.sellingPrice),
          reorderLevel,
          stockBalance,
          lowStock: p.status === 'active' && isLowStock(stockBalance, reorderLevel),
          status: p.status,
          updatedAt: p.updatedAt,
        };
      });

    res.json({ products: mapped, canSeeCost });
  } catch (error) {
    sendError(res, error, 500, 'Failed to load products.');
  }
});

const productCreateSchema = z.object({
  categoryId: z.number().int().positive(),
  code: z.string().trim().min(2).max(50),
  name: z.string().trim().min(2).max(150),
  unit: z.string().trim().min(1).max(20),
  costPrice: z.number().min(0),
  sellingPrice: z.number().min(0),
  reorderLevel: z.number().min(0),
  openingQty: z.number().min(0).optional(),
});

catalogRouter.post('/products', requirePerm('products_prices', 'EDIT'), async (req: AuthRequest, res) => {
  const parsed = productCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid product details.' });
    return;
  }
  try {
    const actor = req.appUser!;
    const created = await db.transaction(async (tx) => {
      const [prod] = await tx
        .insert(products)
        .values({
          categoryId: parsed.data.categoryId,
          code: parsed.data.code.toUpperCase(),
          name: parsed.data.name,
          unit: parsed.data.unit,
          costPrice: parsed.data.costPrice.toFixed(4),
          sellingPrice: parsed.data.sellingPrice.toFixed(2),
          reorderLevel: parsed.data.reorderLevel.toFixed(3),
          status: 'active',
        })
        .returning();

      if (parsed.data.openingQty && parsed.data.openingQty > 0) {
        await tx.insert(stockMovements).values({
          productId: prod.id,
          userId: actor.id,
          type: 'opening',
          quantity: parsed.data.openingQty.toFixed(3),
          unitCost: parsed.data.costPrice.toFixed(4),
          sourceType: 'OPENING',
          sourceLineId: prod.id,
          reason: 'Initial opening stock on product creation',
        });
      }

      await writeAudit(tx, {
        actorId: actor.id,
        actorName: actor.fullName,
        action: 'product.created',
        entityType: 'product',
        entityId: prod.id,
        summary: `Created product ${prod.code} — ${prod.name}`,
        after: parsed.data,
      });
      return prod;
    });

    res.status(201).json({ product: created });
  } catch (error) {
    sendError(res, error, 500, 'Failed to create product.');
  }
});

const productUpdateSchema = z.object({
  categoryId: z.number().int().positive().optional(),
  name: z.string().trim().min(2).max(150).optional(),
  unit: z.string().trim().min(1).max(20).optional(),
  costPrice: z.number().min(0).optional(),
  sellingPrice: z.number().min(0).optional(),
  reorderLevel: z.number().min(0).optional(),
  status: z.enum(['active', 'inactive']).optional(),
});

catalogRouter.patch('/products/:id', requirePerm('products_prices', 'EDIT'), async (req: AuthRequest, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid product ID.' });
    return;
  }
  const parsed = productUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid product update.' });
    return;
  }
  try {
    const actor = req.appUser!;
    const [existing] = await db.select().from(products).where(eq(products.id, id)).limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Product not found.' });
      return;
    }

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(products)
        .set({
          categoryId: parsed.data.categoryId ?? existing.categoryId,
          name: parsed.data.name ?? existing.name,
          unit: parsed.data.unit ?? existing.unit,
          costPrice: parsed.data.costPrice !== undefined ? parsed.data.costPrice.toFixed(4) : existing.costPrice,
          sellingPrice: parsed.data.sellingPrice !== undefined ? parsed.data.sellingPrice.toFixed(2) : existing.sellingPrice,
          reorderLevel: parsed.data.reorderLevel !== undefined ? parsed.data.reorderLevel.toFixed(3) : existing.reorderLevel,
          status: parsed.data.status ?? existing.status,
          updatedAt: new Date(),
        })
        .where(eq(products.id, id))
        .returning();

      const priceChanged =
        (parsed.data.costPrice !== undefined && Number(existing.costPrice) !== parsed.data.costPrice) ||
        (parsed.data.sellingPrice !== undefined && Number(existing.sellingPrice) !== parsed.data.sellingPrice);

      await writeAudit(tx, {
        actorId: actor.id,
        actorName: actor.fullName,
        action: priceChanged ? 'product.price_changed' : 'product.updated',
        entityType: 'product',
        entityId: row.id,
        summary: priceChanged
          ? `Price updated for ${row.code}: cost ${Number(existing.costPrice).toFixed(2)}→${Number(row.costPrice).toFixed(2)}, price ${Number(existing.sellingPrice).toFixed(2)}→${Number(row.sellingPrice).toFixed(2)}`
          : `Updated product ${row.code} — ${row.name} (status: ${row.status})`,
        before: {
          costPrice: existing.costPrice,
          sellingPrice: existing.sellingPrice,
          reorderLevel: existing.reorderLevel,
          status: existing.status,
        },
        after: {
          costPrice: row.costPrice,
          sellingPrice: row.sellingPrice,
          reorderLevel: row.reorderLevel,
          status: row.status,
        },
      });
      return row;
    });

    res.json({ product: updated });
  } catch (error) {
    sendError(res, error, 500, 'Failed to update product.');
  }
});

// Bulk CSV Import (FR-PRD-004: reports invalid rows, does not import invalid rows)
const importSchema = z.object({
  rows: z.array(
    z.object({
      code: z.string(),
      name: z.string(),
      category: z.string(),
      unit: z.string().default('piece'),
      costPrice: z.number(),
      sellingPrice: z.number(),
      reorderLevel: z.number().default(10),
    }),
  ).min(1).max(200),
});

catalogRouter.post('/products/import', requirePerm('products_prices', 'EDIT'), async (req: AuthRequest, res) => {
  const parsed = importSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid import payload.' });
    return;
  }
  try {
    const actor = req.appUser!;
    const allCats = await db.select().from(categories);
    const catMap = new Map(allCats.map((c) => [c.name.toLowerCase(), c.id]));
    const existingCodes = new Set(
      (await db.select({ code: products.code }).from(products)).map((p) => p.code.toUpperCase()),
    );

    const imported: string[] = [];
    const errors: Array<{ row: number; code: string; reason: string }> = [];

    for (let i = 0; i < parsed.data.rows.length; i++) {
      const r = parsed.data.rows[i];
      const code = r.code.trim().toUpperCase();
      if (!code || !r.name.trim()) {
        errors.push({ row: i + 1, code: r.code, reason: 'Code and name are required.' });
        continue;
      }
      if (existingCodes.has(code)) {
        errors.push({ row: i + 1, code, reason: 'Duplicate product code already exists.' });
        continue;
      }
      if (r.costPrice < 0 || r.sellingPrice < 0 || r.reorderLevel < 0) {
        errors.push({ row: i + 1, code, reason: 'Prices and reorder level must be >= 0.' });
        continue;
      }
      const catKey = r.category.trim().toLowerCase();
      let catId = catMap.get(catKey);
      if (!catId && r.category.trim()) {
        const [newCat] = await db
          .insert(categories)
          .values({ name: r.category.trim().slice(0, 80) })
          .onConflictDoNothing()
          .returning();
        if (newCat) {
          catId = newCat.id;
          catMap.set(catKey, newCat.id);
        }
      }
      if (!catId) {
        errors.push({ row: i + 1, code, reason: 'Valid category is required.' });
        continue;
      }

      await db.insert(products).values({
        categoryId: catId,
        code,
        name: r.name.trim().slice(0, 150),
        unit: r.unit.trim().slice(0, 20) || 'piece',
        costPrice: r.costPrice.toFixed(4),
        sellingPrice: r.sellingPrice.toFixed(2),
        reorderLevel: r.reorderLevel.toFixed(3),
        status: 'active',
      });
      existingCodes.add(code);
      imported.push(code);
    }

    if (imported.length > 0) {
      await writeAudit(db, {
        actorId: actor.id,
        actorName: actor.fullName,
        action: 'product.imported',
        entityType: 'product',
        summary: `Imported ${imported.length} products (${errors.length} skipped)`,
      });
    }

    res.json({ importedCount: imported.length, imported, errors });
  } catch (error) {
    sendError(res, error, 500, 'Product import failed.');
  }
});

// Suppliers
catalogRouter.get('/suppliers', requirePerm('suppliers', 'VIEW'), async (req, res) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const rows = await db.select().from(suppliers).orderBy(suppliers.name);

    const poRows = await db.select().from(purchaseOrders);
    const poItemsRows = await db.select().from(purchaseOrderItems);
    const grnRows = await db.select().from(goodsReceivedNotes);

    const mapped = rows
      .filter((s) => {
        if (!q) return true;
        return `${s.name} ${s.contactName ?? ''} ${s.email ?? ''} ${s.phone ?? ''}`.toLowerCase().includes(q);
      })
      .map((s) => {
        const supPos = poRows.filter((po) => po.supplierId === s.id);
        const completedPos = supPos.filter((po) => po.status === 'completed');
        const otifInput = completedPos.map((po) => {
          const lines = poItemsRows.filter((l) => l.poId === po.id);
          const allLinesFull = lines.every((l) => Number(l.acceptedQty) >= Number(l.orderedQty));
          const latestGrn = grnRows
            .filter((g) => g.poId === po.id)
            .sort((a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime())[0];
          return {
            expectedDate: po.expectedDate,
            completedAt: latestGrn ? new Date(latestGrn.receivedAt).toISOString() : null,
            allLinesFull,
          };
        });
        const totalSpend = poItemsRows
          .filter((l) => supPos.some((p) => p.id === l.poId))
          .reduce((acc, l) => acc + Number(l.acceptedQty) * Number(l.unitPrice), 0);

        return {
          ...s,
          orderCount: supPos.length,
          openOrderCount: supPos.filter((p) => ['approved', 'partly_received'].includes(p.status)).length,
          totalSpend: Math.round(totalSpend * 100) / 100,
          otifPct: computeSupplierOtif(otifInput),
        };
      });

    res.json({ suppliers: mapped });
  } catch (error) {
    sendError(res, error, 500, 'Failed to load suppliers.');
  }
});

const supplierSchema = z.object({
  name: z.string().trim().min(2).max(150),
  contactName: z.string().trim().max(100).optional().nullable(),
  phone: z.string().trim().max(30).optional().nullable(),
  email: z.string().trim().email().max(150).optional().or(z.literal('')).nullable(),
  address: z.string().trim().max(250).optional().nullable(),
  leadTimeDays: z.number().int().min(0).max(180).default(5),
  status: z.enum(['active', 'inactive']).optional(),
  confirmDuplicate: z.boolean().optional(),
});

catalogRouter.post('/suppliers', requirePerm('suppliers', 'EDIT'), async (req: AuthRequest, res) => {
  const parsed = supplierSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid supplier details.' });
    return;
  }
  try {
    const actor = req.appUser!;
    // Duplicate warning (FR-SUP-002)
    if (!parsed.data.confirmDuplicate) {
      const possible = await db
        .select()
        .from(suppliers)
        .where(
          sql`LOWER(${suppliers.name}) = ${parsed.data.name.toLowerCase()}${
            parsed.data.email ? sql` OR LOWER(${suppliers.email}) = ${parsed.data.email.toLowerCase()}` : sql``
          }`,
        );
      if (possible.length > 0) {
        res.status(409).json({
          warning: 'duplicate',
          error: `Possible duplicate supplier found: ${possible[0].name}. Confirm to create anyway.`,
        });
        return;
      }
    }

    const [created] = await db
      .insert(suppliers)
      .values({
        name: parsed.data.name,
        contactName: parsed.data.contactName || null,
        phone: parsed.data.phone || null,
        email: parsed.data.email || null,
        address: parsed.data.address || null,
        leadTimeDays: parsed.data.leadTimeDays,
        status: 'active',
      })
      .returning();

    await writeAudit(db, {
      actorId: actor.id,
      actorName: actor.fullName,
      action: 'supplier.created',
      entityType: 'supplier',
      entityId: created.id,
      summary: `Created supplier ${created.name}`,
    });

    res.status(201).json({ supplier: created });
  } catch (error) {
    sendError(res, error, 500, 'Failed to create supplier.');
  }
});

catalogRouter.patch('/suppliers/:id', requirePerm('suppliers', 'EDIT'), async (req: AuthRequest, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid supplier ID.' });
    return;
  }
  const parsed = supplierSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid supplier update.' });
    return;
  }
  try {
    const actor = req.appUser!;
    const [existing] = await db.select().from(suppliers).where(eq(suppliers.id, id)).limit(1);
    if (!existing) {
      res.status(404).json({ error: 'Supplier not found.' });
      return;
    }

    const [updated] = await db
      .update(suppliers)
      .set({
        name: parsed.data.name ?? existing.name,
        contactName: parsed.data.contactName !== undefined ? parsed.data.contactName || null : existing.contactName,
        phone: parsed.data.phone !== undefined ? parsed.data.phone || null : existing.phone,
        email: parsed.data.email !== undefined ? parsed.data.email || null : existing.email,
        address: parsed.data.address !== undefined ? parsed.data.address || null : existing.address,
        leadTimeDays: parsed.data.leadTimeDays ?? existing.leadTimeDays,
        status: parsed.data.status ?? existing.status,
        updatedAt: new Date(),
      })
      .where(eq(suppliers.id, id))
      .returning();

    await writeAudit(db, {
      actorId: actor.id,
      actorName: actor.fullName,
      action: 'supplier.updated',
      entityType: 'supplier',
      entityId: updated.id,
      summary: `Updated supplier ${updated.name} (status: ${updated.status})`,
    });

    res.json({ supplier: updated });
  } catch (error) {
    sendError(res, error, 500, 'Failed to update supplier.');
  }
});

// Supplier order history
catalogRouter.get('/suppliers/:id/history', requirePerm('suppliers', 'VIEW'), async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid supplier ID.' });
    return;
  }
  try {
    const orders = await db
      .select()
      .from(purchaseOrders)
      .where(eq(purchaseOrders.supplierId, id))
      .orderBy(desc(purchaseOrders.orderDate));
    const grns = await db
      .select({
        id: goodsReceivedNotes.id,
        grnNo: goodsReceivedNotes.grnNo,
        poId: goodsReceivedNotes.poId,
        poNo: purchaseOrders.poNo,
        receivedAt: goodsReceivedNotes.receivedAt,
        status: goodsReceivedNotes.status,
      })
      .from(goodsReceivedNotes)
      .innerJoin(purchaseOrders, and(eq(goodsReceivedNotes.poId, purchaseOrders.id), eq(purchaseOrders.supplierId, id)))
      .orderBy(desc(goodsReceivedNotes.receivedAt));
    res.json({ orders, grns });
  } catch (error) {
    sendError(res, error, 500, 'Failed to load supplier history.');
  }
});
