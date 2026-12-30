import { Router } from 'express';
import { eq, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  categories,
  goodsReceivedNotes,
  products,
  purchaseOrderItems,
  purchaseOrders,
  suppliers,
} from '../../db/schema.ts';
import { getStockBalanceMap } from '../../db/helpers.ts';
import { type AuthRequest } from '../../middleware/auth.ts';
import { sendError } from '../context.ts';
import {
  computeSupplierOtif,
  getAllowedReports,
  isLowStock,
  roundMoney,
  type ReportKey,
} from '../../lib/erp-rules.ts';

export const reportsRouter = Router();

function parseOptionalInt(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d+$/.test(value.trim())) return null;
  const n = Number(value.trim());
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

// All 7 proposal reports (Table 22, p.20) with strict Table 21 role scoping (FR-REP-003)
reportsRouter.get('/reports/:type', async (req: AuthRequest, res) => {
  try {
    const user = req.appUser!;
    const reportType = req.params.type as ReportKey;
    const allowedReports = getAllowedReports(user.roleName);
    if (!allowedReports.includes(reportType)) {
      const known: ReportKey[] = [
        'sales',
        'best_sellers',
        'stock',
        'valuation',
        'purchases',
        'supplier_performance',
        'gross_profit',
      ];
      if (!known.includes(reportType)) {
        res.status(404).json({ error: 'Unknown report type.' });
        return;
      }
      res.status(403).json({
        error: `Permission denied: ${user.roleName} cannot access the ${reportType.replace(/_/g, ' ')} report.`,
      });
      return;
    }

    const fromDate = typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from)
      ? `${req.query.from}T00:00:00.000Z`
      : new Date(Date.now() - 30 * 86400_000).toISOString();
    const toDate = typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to)
      ? `${req.query.to}T23:59:59.999Z`
      : new Date().toISOString();

    const categoryId = parseOptionalInt(req.query.categoryId);
    const supplierId = parseOptionalInt(req.query.supplierId);
    const requestedCashierId = parseOptionalInt(req.query.cashierId);
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const order = req.query.order === 'slow' ? 'slow' : 'best';

    if (reportType === 'sales') {
      const cashierId = user.roleName === 'Cashier' ? user.id : requestedCashierId;

      if (categoryId) {
        // When filtering sales by category, aggregate from sale_items joined with products
        const rows = await db.execute(sql`
          SELECT
            TO_CHAR(s.sold_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
            COUNT(DISTINCT s.sale_id)::int AS transactions,
            COALESCE(SUM((si.quantity - si.returned_qty) * si.unit_price), 0)::text AS gross_sales,
            COALESCE(SUM(si.discount), 0)::text AS discounts,
            COALESCE(SUM(si.tax), 0)::text AS tax,
            COALESCE(SUM((si.quantity - si.returned_qty) * si.unit_price - si.discount), 0)::text AS net_sales,
            COALESCE(SUM((si.quantity - si.returned_qty) * si.unit_price - si.discount + si.tax), 0)::text AS total_collected
          FROM sale_items si
          INNER JOIN sales s ON s.sale_id = si.sale_id
          INNER JOIN products p ON p.product_id = si.product_id
          WHERE s.sold_at >= ${fromDate}::timestamptz
            AND s.sold_at <= ${toDate}::timestamptz
            AND p.category_id = ${categoryId}
            ${cashierId ? sql`AND s.user_id = ${cashierId}` : sql``}
          GROUP BY day
          ORDER BY day ASC
        `);
        res.json({
          type: 'sales',
          rows: (rows.rows as Array<Record<string, string | number>>).map((r) => ({
            day: String(r.day),
            transactions: Number(r.transactions),
            grossSales: roundMoney(Number(r.gross_sales)),
            discounts: roundMoney(Number(r.discounts)),
            tax: roundMoney(Number(r.tax)),
            netSales: roundMoney(Number(r.net_sales)),
            totalCollected: roundMoney(Number(r.total_collected)),
          })),
        });
        return;
      }

      const rows = await db.execute(sql`
        SELECT
          TO_CHAR(s.sold_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
          COUNT(DISTINCT s.sale_id)::int AS transactions,
          COALESCE(SUM(s.subtotal), 0)::text AS gross_sales,
          COALESCE(SUM(s.discount_total), 0)::text AS discounts,
          COALESCE(SUM(s.tax_total), 0)::text AS tax,
          COALESCE(SUM(s.subtotal - s.discount_total), 0)::text AS net_sales,
          COALESCE(SUM(s.total), 0)::text AS total_collected
        FROM sales s
        WHERE s.sold_at >= ${fromDate}::timestamptz
          AND s.sold_at <= ${toDate}::timestamptz
          ${cashierId ? sql`AND s.user_id = ${cashierId}` : sql``}
        GROUP BY day
        ORDER BY day ASC
      `);
      res.json({
        type: 'sales',
        rows: (rows.rows as Array<Record<string, string | number>>).map((r) => ({
          day: String(r.day),
          transactions: Number(r.transactions),
          grossSales: roundMoney(Number(r.gross_sales)),
          discounts: roundMoney(Number(r.discounts)),
          tax: roundMoney(Number(r.tax)),
          netSales: roundMoney(Number(r.net_sales)),
          totalCollected: roundMoney(Number(r.total_collected)),
        })),
      });
      return;
    }

    if (reportType === 'best_sellers') {
      const sortClause =
        order === 'slow'
          ? sql`ORDER BY SUM(si.quantity - si.returned_qty) ASC, p.name ASC`
          : sql`ORDER BY SUM(si.quantity - si.returned_qty) DESC, p.name ASC`;
      const rows = await db.execute(sql`
        SELECT
          p.code,
          p.name,
          c.name AS category_name,
          p.unit,
          COALESCE(SUM(si.quantity - si.returned_qty), 0)::text AS net_qty,
          COALESCE(SUM((si.quantity - si.returned_qty) * si.unit_price - si.discount), 0)::text AS net_revenue
        FROM sale_items si
        INNER JOIN sales s ON s.sale_id = si.sale_id
        INNER JOIN products p ON p.product_id = si.product_id
        INNER JOIN categories c ON c.category_id = p.category_id
        WHERE s.sold_at >= ${fromDate}::timestamptz
          AND s.sold_at <= ${toDate}::timestamptz
          ${categoryId ? sql`AND p.category_id = ${categoryId}` : sql``}
        GROUP BY p.product_id, p.code, p.name, c.name, p.unit
        ${sortClause}
      `);
      res.json({
        type: 'best_sellers',
        order,
        rows: (rows.rows as Array<Record<string, string>>).map((r) => ({
          code: r.code,
          name: r.name,
          categoryName: r.category_name,
          unit: r.unit,
          netQty: Number(r.net_qty),
          netRevenue: roundMoney(Number(r.net_revenue)),
        })),
      });
      return;
    }

    if (reportType === 'stock') {
      const [prods, balanceMap] = await Promise.all([
        db
          .select({
            id: products.id,
            code: products.code,
            name: products.name,
            categoryId: products.categoryId,
            categoryName: categories.name,
            unit: products.unit,
            reorderLevel: products.reorderLevel,
            status: products.status,
          })
          .from(products)
          .innerJoin(categories, eq(products.categoryId, categories.id))
          .orderBy(products.name),
        getStockBalanceMap(),
      ]);
      const filteredProds = categoryId ? prods.filter((p) => p.categoryId === categoryId) : prods;
      res.json({
        type: 'stock',
        rows: filteredProds.map((p) => {
          const balance = balanceMap.get(p.id) ?? 0;
          const reorderLevel = Number(p.reorderLevel);
          return {
            code: p.code,
            name: p.name,
            categoryName: p.categoryName,
            unit: p.unit,
            balance,
            reorderLevel,
            status: isLowStock(balance, reorderLevel) ? 'Low stock' : 'In stock',
          };
        }),
      });
      return;
    }

    if (reportType === 'valuation') {
      const [prods, balanceMap] = await Promise.all([
        db
          .select({
            id: products.id,
            code: products.code,
            name: products.name,
            categoryId: products.categoryId,
            categoryName: categories.name,
            unit: products.unit,
            costPrice: products.costPrice,
            sellingPrice: products.sellingPrice,
          })
          .from(products)
          .innerJoin(categories, eq(products.categoryId, categories.id))
          .orderBy(products.name),
        getStockBalanceMap(),
      ]);
      const filteredProds = categoryId ? prods.filter((p) => p.categoryId === categoryId) : prods;
      res.json({
        type: 'valuation',
        rows: filteredProds.map((p) => {
          const balance = Math.max(0, balanceMap.get(p.id) ?? 0);
          const unitCost = Number(p.costPrice);
          const retailValue = roundMoney(balance * Number(p.sellingPrice));
          return {
            code: p.code,
            name: p.name,
            categoryName: p.categoryName,
            unit: p.unit,
            balance,
            unitCost: roundMoney(unitCost),
            costValuation: roundMoney(balance * unitCost),
            retailValue,
          };
        }),
      });
      return;
    }

    if (reportType === 'purchases') {
      const rows = await db.execute(sql`
        SELECT
          po.po_no,
          s.name AS supplier_name,
          po.order_date,
          po.status,
          COALESCE(SUM(poi.ordered_qty * poi.unit_price), 0)::text AS ordered_value,
          COALESCE(SUM(poi.accepted_qty * poi.unit_price), 0)::text AS received_value,
          COALESCE(SUM(poi.ordered_qty), 0)::text AS ordered_qty,
          COALESCE(SUM(poi.accepted_qty), 0)::text AS accepted_qty
        FROM purchase_orders po
        INNER JOIN suppliers s ON s.supplier_id = po.supplier_id
        INNER JOIN purchase_order_items poi ON poi.po_id = po.po_id
        WHERE po.order_date >= ${fromDate.slice(0, 10)}::date
          AND po.order_date <= ${toDate.slice(0, 10)}::date
          ${supplierId ? sql`AND po.supplier_id = ${supplierId}` : sql``}
        GROUP BY po.po_id, po.po_no, s.name, po.order_date, po.status
        ORDER BY po.order_date DESC
      `);
      res.json({
        type: 'purchases',
        rows: (rows.rows as Array<Record<string, string>>).map((r) => ({
          poNo: r.po_no,
          supplierName: r.supplier_name,
          orderDate: String(r.order_date),
          status: r.status,
          orderedQty: Number(r.ordered_qty),
          acceptedQty: Number(r.accepted_qty),
          orderedValue: roundMoney(Number(r.ordered_value)),
          receivedValue: roundMoney(Number(r.received_value)),
        })),
      });
      return;
    }

    if (reportType === 'supplier_performance') {
      const [supRows, poRows, poItemsRows, grnRows] = await Promise.all([
        db.select().from(suppliers).orderBy(suppliers.name),
        db.select().from(purchaseOrders),
        db.select().from(purchaseOrderItems),
        db.select().from(goodsReceivedNotes),
      ]);
      const fromDay = fromDate.slice(0, 10);
      const toDay = toDate.slice(0, 10);
      const filteredSuppliers = supplierId ? supRows.filter((s) => s.id === supplierId) : supRows;

      res.json({
        type: 'supplier_performance',
        rows: filteredSuppliers.map((s) => {
          const orders = poRows.filter(
            (p) =>
              p.supplierId === s.id &&
              String(p.orderDate) >= fromDay &&
              String(p.orderDate) <= toDay,
          );
          const completed = orders.filter((p) => p.status === 'completed');
          const otifInput = completed.map((po) => {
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
            .filter((l) => orders.some((p) => p.id === l.poId))
            .reduce((sum, l) => sum + Number(l.acceptedQty) * Number(l.unitPrice), 0);

          return {
            supplier: s.name,
            leadTimeDays: s.leadTimeDays,
            totalOrders: orders.length,
            completedOrders: completed.length,
            otifPct: computeSupplierOtif(otifInput),
            totalSpend: roundMoney(totalSpend),
          };
        }),
      });
      return;
    }

    if (reportType === 'gross_profit') {
      const pattern = `%${q}%`;
      const rows = await db.execute(sql`
        SELECT
          p.code,
          p.name,
          c.name AS category_name,
          COALESCE(SUM(si.quantity - si.returned_qty), 0)::text AS net_qty,
          COALESCE(SUM((si.quantity - si.returned_qty) * si.unit_price - si.discount), 0)::text AS net_sales,
          COALESCE(SUM((si.quantity - si.returned_qty) * si.unit_cost), 0)::text AS cogs
        FROM sale_items si
        INNER JOIN sales s ON s.sale_id = si.sale_id
        INNER JOIN products p ON p.product_id = si.product_id
        INNER JOIN categories c ON c.category_id = p.category_id
        WHERE s.sold_at >= ${fromDate}::timestamptz
          AND s.sold_at <= ${toDate}::timestamptz
          ${q ? sql`AND (LOWER(p.code) LIKE ${pattern} OR LOWER(p.name) LIKE ${pattern})` : sql``}
        GROUP BY p.product_id, p.code, p.name, c.name
        ORDER BY (SUM((si.quantity - si.returned_qty) * si.unit_price - si.discount) - SUM((si.quantity - si.returned_qty) * si.unit_cost)) DESC
      `);
      res.json({
        type: 'gross_profit',
        rows: (rows.rows as Array<Record<string, string>>).map((r) => {
          const netSales = roundMoney(Number(r.net_sales));
          const cogs = roundMoney(Number(r.cogs));
          const grossProfit = roundMoney(netSales - cogs);
          const marginPct = netSales > 0 ? roundMoney((grossProfit / netSales) * 100) : 0;
          return {
            code: r.code,
            name: r.name,
            categoryName: r.category_name,
            netQty: Number(r.net_qty),
            netSales,
            cogs,
            grossProfit,
            marginPct,
          };
        }),
      });
      return;
    }

    res.status(404).json({ error: 'Unknown report type.' });
  } catch (error) {
    sendError(res, error, 500, 'Failed to generate report.');
  }
});
