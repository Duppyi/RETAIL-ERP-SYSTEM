import {
  pgTable,
  bigserial,
  bigint,
  varchar,
  text,
  boolean,
  numeric,
  timestamp,
  date,
  integer,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';

// 1. Roles
export const roles = pgTable('roles', {
  id: bigserial('role_id', { mode: 'number' }).primaryKey(),
  name: varchar('name', { length: 50 }).notNull().unique(),
  description: varchar('description', { length: 200 }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 2. Users (linked to Firebase Auth UID)
export const users = pgTable('users', {
  id: bigserial('user_id', { mode: 'number' }).primaryKey(),
  uid: varchar('uid', { length: 128 }).unique(),
  roleId: bigint('role_id', { mode: 'number' })
    .notNull()
    .references(() => roles.id, { onDelete: 'restrict' }),
  username: varchar('username', { length: 50 }).notNull().unique(),
  email: varchar('email', { length: 150 }).notNull().unique(),
  fullName: varchar('full_name', { length: 100 }).notNull(),
  isActive: boolean('is_active').default(true).notNull(),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 3. Categories
export const categories = pgTable('categories', {
  id: bigserial('category_id', { mode: 'number' }).primaryKey(),
  name: varchar('name', { length: 80 }).notNull().unique(),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 4. Products
export const products = pgTable(
  'products',
  {
    id: bigserial('product_id', { mode: 'number' }).primaryKey(),
    categoryId: bigint('category_id', { mode: 'number' })
      .notNull()
      .references(() => categories.id, { onDelete: 'restrict' }),
    code: varchar('code', { length: 50 }).notNull().unique(),
    name: varchar('name', { length: 150 }).notNull(),
    unit: varchar('unit', { length: 20 }).notNull().default('piece'),
    costPrice: numeric('cost_price', { precision: 14, scale: 4 }).notNull().default('0.0000'),
    sellingPrice: numeric('selling_price', { precision: 14, scale: 2 }).notNull().default('0.00'),
    reorderLevel: numeric('reorder_level', { precision: 14, scale: 3 }).notNull().default('0.000'),
    status: varchar('status', { length: 10 }).notNull().default('active'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('products_category_idx').on(t.categoryId), index('products_status_idx').on(t.status)],
);

// 5. Suppliers
export const suppliers = pgTable('suppliers', {
  id: bigserial('supplier_id', { mode: 'number' }).primaryKey(),
  name: varchar('name', { length: 150 }).notNull(),
  contactName: varchar('contact_name', { length: 100 }),
  phone: varchar('phone', { length: 30 }),
  email: varchar('email', { length: 150 }),
  address: varchar('address', { length: 250 }),
  leadTimeDays: integer('lead_time_days').notNull().default(5),
  status: varchar('status', { length: 10 }).notNull().default('active'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Supporting: Cash Sessions
export const cashSessions = pgTable('cash_sessions', {
  id: bigserial('session_id', { mode: 'number' }).primaryKey(),
  sessionNo: varchar('session_no', { length: 30 }).notNull().unique(),
  userId: bigint('user_id', { mode: 'number' })
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  openedAt: timestamp('opened_at', { withTimezone: true }).defaultNow().notNull(),
  openingFloat: numeric('opening_float', { precision: 14, scale: 2 }).notNull().default('0.00'),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  expectedCash: numeric('expected_cash', { precision: 14, scale: 2 }),
  countedCash: numeric('counted_cash', { precision: 14, scale: 2 }),
  variance: numeric('variance', { precision: 14, scale: 2 }),
  varianceReason: varchar('variance_reason', { length: 250 }),
  reviewedBy: bigint('reviewed_by', { mode: 'number' }).references(() => users.id, {
    onDelete: 'restrict',
  }),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  status: varchar('status', { length: 12 }).notNull().default('open'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 6. Sales
export const sales = pgTable(
  'sales',
  {
    id: bigserial('sale_id', { mode: 'number' }).primaryKey(),
    receiptNo: varchar('receipt_no', { length: 30 }).notNull().unique(),
    userId: bigint('user_id', { mode: 'number' })
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    cashSessionId: bigint('cash_session_id', { mode: 'number' }).references(() => cashSessions.id, {
      onDelete: 'restrict',
    }),
    soldAt: timestamp('sold_at', { withTimezone: true }).defaultNow().notNull(),
    subtotal: numeric('subtotal', { precision: 14, scale: 2 }).notNull().default('0.00'),
    discountTotal: numeric('discount_total', { precision: 14, scale: 2 }).notNull().default('0.00'),
    discountApprovedBy: bigint('discount_approved_by', { mode: 'number' }).references(
      () => users.id,
      { onDelete: 'restrict' },
    ),
    taxRate: numeric('tax_rate', { precision: 6, scale: 4 }).notNull().default('0.0000'),
    taxTotal: numeric('tax_total', { precision: 14, scale: 2 }).notNull().default('0.00'),
    total: numeric('total', { precision: 14, scale: 2 }).notNull().default('0.00'),
    status: varchar('status', { length: 15 }).notNull().default('completed'),
    idempotencyKey: varchar('idempotency_key', { length: 64 }).notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('sales_sold_at_idx').on(t.soldAt), index('sales_user_idx').on(t.userId)],
);

// 7. Sale Items
export const saleItems = pgTable(
  'sale_items',
  {
    id: bigserial('sale_item_id', { mode: 'number' }).primaryKey(),
    saleId: bigint('sale_id', { mode: 'number' })
      .notNull()
      .references(() => sales.id, { onDelete: 'restrict' }),
    productId: bigint('product_id', { mode: 'number' })
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    quantity: numeric('quantity', { precision: 14, scale: 3 }).notNull(),
    returnedQty: numeric('returned_qty', { precision: 14, scale: 3 }).notNull().default('0.000'),
    unitPrice: numeric('unit_price', { precision: 14, scale: 2 }).notNull(),
    unitCost: numeric('unit_cost', { precision: 14, scale: 4 }).notNull(),
    discount: numeric('discount', { precision: 14, scale: 2 }).notNull().default('0.00'),
    tax: numeric('tax', { precision: 14, scale: 2 }).notNull().default('0.00'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('sale_items_sale_idx').on(t.saleId), index('sale_items_product_idx').on(t.productId)],
);

// 8. Payments
export const payments = pgTable('payments', {
  id: bigserial('payment_id', { mode: 'number' }).primaryKey(),
  saleId: bigint('sale_id', { mode: 'number' })
    .notNull()
    .references(() => sales.id, { onDelete: 'restrict' }),
  method: varchar('method', { length: 20 }).notNull(),
  amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
  paidAt: timestamp('paid_at', { withTimezone: true }).defaultNow().notNull(),
  reference: varchar('reference', { length: 60 }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Supporting: Returns & Return Items
export const returns = pgTable('returns', {
  id: bigserial('return_id', { mode: 'number' }).primaryKey(),
  returnNo: varchar('return_no', { length: 30 }).notNull().unique(),
  saleId: bigint('sale_id', { mode: 'number' })
    .notNull()
    .references(() => sales.id, { onDelete: 'restrict' }),
  userId: bigint('user_id', { mode: 'number' })
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  authorizedBy: bigint('authorized_by', { mode: 'number' }).references(() => users.id, {
    onDelete: 'restrict',
  }),
  reason: varchar('reason', { length: 250 }).notNull(),
  refundTotal: numeric('refund_total', { precision: 14, scale: 2 }).notNull(),
  refundMethod: varchar('refund_method', { length: 20 }).notNull().default('cash'),
  returnedAt: timestamp('returned_at', { withTimezone: true }).defaultNow().notNull(),
  idempotencyKey: varchar('idempotency_key', { length: 64 }).notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const returnItems = pgTable('return_items', {
  id: bigserial('return_item_id', { mode: 'number' }).primaryKey(),
  returnId: bigint('return_id', { mode: 'number' })
    .notNull()
    .references(() => returns.id, { onDelete: 'restrict' }),
  saleItemId: bigint('sale_item_id', { mode: 'number' })
    .notNull()
    .references(() => saleItems.id, { onDelete: 'restrict' }),
  productId: bigint('product_id', { mode: 'number' })
    .notNull()
    .references(() => products.id, { onDelete: 'restrict' }),
  quantity: numeric('quantity', { precision: 14, scale: 3 }).notNull(),
  refundAmount: numeric('refund_amount', { precision: 14, scale: 2 }).notNull(),
  disposition: varchar('disposition', { length: 20 }).notNull(), // restock | damaged | supplier_return
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Supporting: Purchase Requests & Items
export const purchaseRequests = pgTable('purchase_requests', {
  id: bigserial('pr_id', { mode: 'number' }).primaryKey(),
  prNo: varchar('pr_no', { length: 30 }).notNull().unique(),
  requestedBy: bigint('requested_by', { mode: 'number' })
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  supplierId: bigint('supplier_id', { mode: 'number' }).references(() => suppliers.id, {
    onDelete: 'restrict',
  }),
  status: varchar('status', { length: 16 }).notNull().default('submitted'), // submitted | approved | rejected | ordered | cancelled
  notes: varchar('notes', { length: 400 }),
  decisionBy: bigint('decision_by', { mode: 'number' }).references(() => users.id, {
    onDelete: 'restrict',
  }),
  decisionAt: timestamp('decision_at', { withTimezone: true }),
  decisionReason: varchar('decision_reason', { length: 250 }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const purchaseRequestItems = pgTable('purchase_request_items', {
  id: bigserial('pr_item_id', { mode: 'number' }).primaryKey(),
  prId: bigint('pr_id', { mode: 'number' })
    .notNull()
    .references(() => purchaseRequests.id, { onDelete: 'cascade' }),
  productId: bigint('product_id', { mode: 'number' })
    .notNull()
    .references(() => products.id, { onDelete: 'restrict' }),
  requestedQty: numeric('requested_qty', { precision: 14, scale: 3 }).notNull(),
  estimatedUnitPrice: numeric('estimated_unit_price', { precision: 14, scale: 4 })
    .notNull()
    .default('0.0000'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 9. Purchase Orders
export const purchaseOrders = pgTable('purchase_orders', {
  id: bigserial('po_id', { mode: 'number' }).primaryKey(),
  poNo: varchar('po_no', { length: 30 }).notNull().unique(),
  prId: bigint('pr_id', { mode: 'number' }).references(() => purchaseRequests.id, {
    onDelete: 'restrict',
  }),
  supplierId: bigint('supplier_id', { mode: 'number' })
    .notNull()
    .references(() => suppliers.id, { onDelete: 'restrict' }),
  createdBy: bigint('created_by', { mode: 'number' })
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  approvedBy: bigint('approved_by', { mode: 'number' }).references(() => users.id, {
    onDelete: 'restrict',
  }),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  orderDate: date('order_date').notNull(),
  expectedDate: date('expected_date'),
  status: varchar('status', { length: 18 }).notNull().default('draft'), // draft | approved | partly_received | completed | cancelled
  notes: varchar('notes', { length: 400 }),
  cancelReason: varchar('cancel_reason', { length: 250 }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 10. Purchase Order Items
export const purchaseOrderItems = pgTable(
  'purchase_order_items',
  {
    id: bigserial('po_item_id', { mode: 'number' }).primaryKey(),
    poId: bigint('po_id', { mode: 'number' })
      .notNull()
      .references(() => purchaseOrders.id, { onDelete: 'restrict' }),
    productId: bigint('product_id', { mode: 'number' })
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    orderedQty: numeric('ordered_qty', { precision: 14, scale: 3 }).notNull(),
    acceptedQty: numeric('accepted_qty', { precision: 14, scale: 3 }).notNull().default('0.000'),
    cancelledQty: numeric('cancelled_qty', { precision: 14, scale: 3 }).notNull().default('0.000'),
    unitPrice: numeric('unit_price', { precision: 14, scale: 4 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex('po_items_po_product_uq').on(t.poId, t.productId)],
);

// 11. Goods Received Notes
export const goodsReceivedNotes = pgTable('goods_received_notes', {
  id: bigserial('grn_id', { mode: 'number' }).primaryKey(),
  grnNo: varchar('grn_no', { length: 30 }).notNull().unique(),
  poId: bigint('po_id', { mode: 'number' })
    .notNull()
    .references(() => purchaseOrders.id, { onDelete: 'restrict' }),
  receivedBy: bigint('received_by', { mode: 'number' })
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  receivedAt: timestamp('received_at', { withTimezone: true }).defaultNow().notNull(),
  status: varchar('status', { length: 12 }).notNull().default('posted'),
  notes: varchar('notes', { length: 400 }),
  idempotencyKey: varchar('idempotency_key', { length: 64 }).notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 12. Received Items
export const receivedItems = pgTable('received_items', {
  id: bigserial('received_item_id', { mode: 'number' }).primaryKey(),
  grnId: bigint('grn_id', { mode: 'number' })
    .notNull()
    .references(() => goodsReceivedNotes.id, { onDelete: 'restrict' }),
  poItemId: bigint('po_item_id', { mode: 'number' })
    .notNull()
    .references(() => purchaseOrderItems.id, { onDelete: 'restrict' }),
  productId: bigint('product_id', { mode: 'number' })
    .notNull()
    .references(() => products.id, { onDelete: 'restrict' }),
  deliveredQty: numeric('delivered_qty', { precision: 14, scale: 3 }).notNull(),
  acceptedQty: numeric('accepted_qty', { precision: 14, scale: 3 }).notNull(),
  rejectedQty: numeric('rejected_qty', { precision: 14, scale: 3 }).notNull().default('0.000'),
  reason: varchar('reason', { length: 200 }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// 13. Stock Movements (immutable ledger)
export const stockMovements = pgTable(
  'stock_movements',
  {
    id: bigserial('movement_id', { mode: 'number' }).primaryKey(),
    productId: bigint('product_id', { mode: 'number' })
      .notNull()
      .references(() => products.id, { onDelete: 'restrict' }),
    userId: bigint('user_id', { mode: 'number' })
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    type: varchar('type', { length: 20 }).notNull(), // opening | receipt | sale | return | adjustment | damage | loss
    quantity: numeric('quantity', { precision: 14, scale: 3 }).notNull(), // signed, non-zero
    unitCost: numeric('unit_cost', { precision: 14, scale: 4 }).notNull().default('0.0000'),
    sourceType: varchar('source_type', { length: 25 }).notNull(), // OPENING | GRN | SALE | RETURN | COUNT
    sourceLineId: bigint('source_line_id', { mode: 'number' }).notNull(),
    reason: varchar('reason', { length: 200 }),
    movedAt: timestamp('moved_at', { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('stock_movements_source_uq').on(t.sourceType, t.sourceLineId, t.type),
    index('stock_movements_product_idx').on(t.productId),
    index('stock_movements_moved_at_idx').on(t.movedAt),
  ],
);

// Supporting: Stock Counts & Lines
export const stockCounts = pgTable('stock_counts', {
  id: bigserial('count_id', { mode: 'number' }).primaryKey(),
  countNo: varchar('count_no', { length: 30 }).notNull().unique(),
  createdBy: bigint('created_by', { mode: 'number' })
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  approvedBy: bigint('approved_by', { mode: 'number' }).references(() => users.id, {
    onDelete: 'restrict',
  }),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  status: varchar('status', { length: 16 }).notNull().default('submitted'), // submitted | approved | rejected
  notes: varchar('notes', { length: 300 }),
  decisionReason: varchar('decision_reason', { length: 250 }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const stockCountLines = pgTable('stock_count_lines', {
  id: bigserial('count_line_id', { mode: 'number' }).primaryKey(),
  countId: bigint('count_id', { mode: 'number' })
    .notNull()
    .references(() => stockCounts.id, { onDelete: 'cascade' }),
  productId: bigint('product_id', { mode: 'number' })
    .notNull()
    .references(() => products.id, { onDelete: 'restrict' }),
  systemQty: numeric('system_qty', { precision: 14, scale: 3 }).notNull(),
  countedQty: numeric('counted_qty', { precision: 14, scale: 3 }).notNull(),
  varianceQty: numeric('variance_qty', { precision: 14, scale: 3 }).notNull(),
  reason: varchar('reason', { length: 200 }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Supporting: Audit Events
export const auditEvents = pgTable(
  'audit_events',
  {
    id: bigserial('audit_id', { mode: 'number' }).primaryKey(),
    actorId: bigint('actor_id', { mode: 'number' }).references(() => users.id, {
      onDelete: 'set null',
    }),
    actorName: varchar('actor_name', { length: 120 }).notNull(),
    action: varchar('action', { length: 60 }).notNull(),
    entityType: varchar('entity_type', { length: 40 }).notNull(),
    entityId: varchar('entity_id', { length: 40 }),
    summary: text('summary').notNull(),
    beforeJson: text('before_json'),
    afterJson: text('after_json'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index('audit_events_created_idx').on(t.createdAt)],
);

// Supporting: Application Settings
export const appSettings = pgTable('app_settings', {
  id: bigserial('setting_id', { mode: 'number' }).primaryKey(),
  key: varchar('key', { length: 60 }).notNull().unique(),
  value: text('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// Supporting: Sequential Document Numbering
export const docSequences = pgTable('doc_sequences', {
  prefix: varchar('prefix', { length: 16 }).primaryKey(),
  lastValue: integer('last_value').notNull().default(0),
});
