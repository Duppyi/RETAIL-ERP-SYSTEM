import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateSaleTotals,
  canApproveOwnWork,
  canTransitionPoStatus,
  computeCashVariance,
  computeOutstandingQty,
  computePoStatusAfterReceipt,
  computeSupplierOtif,
  formatDocNumber,
  getAllowedReports,
  hasPermission,
  isLowStock,
  validateDiscountApproval,
  validateGrnLine,
  validatePaymentSufficiency,
  validateReturnQty,
} from './erp-rules';

test('calculateSaleTotals computes subtotal, discount, tax, and total accurately', () => {
  const result = calculateSaleTotals(
    [
      { quantity: 2, unitPrice: 10.0, discount: 2.0 },
      { quantity: 3, unitPrice: 5.5, discount: 0 },
    ],
    0.15,
    0,
  );
  assert.equal(result.subtotal, 36.5);
  assert.equal(result.discountTotal, 2.0);
  assert.equal(result.taxTotal, 5.18);
  assert.equal(result.total, 39.68);
});

test('calculateSaleTotals applies cart-level discount proportionally', () => {
  const result = calculateSaleTotals(
    [
      { quantity: 1, unitPrice: 60 },
      { quantity: 1, unitPrice: 40 },
    ],
    0.1,
    10,
  );
  assert.equal(result.subtotal, 100);
  assert.equal(result.discountTotal, 10);
  assert.equal(result.taxTotal, 9);
  assert.equal(result.total, 99);
  assert.equal(result.effectiveDiscountPct, 10);
});

test('calculateSaleTotals rejects zero quantity and excessive discount', () => {
  assert.throws(() => calculateSaleTotals([{ quantity: 0, unitPrice: 10 }], 0.1));
  assert.throws(() => calculateSaleTotals([{ quantity: 1, unitPrice: 10, discount: 15 }], 0.1));
});

test('validateDiscountApproval enforces manager override limit', () => {
  assert.deepEqual(validateDiscountApproval(5, 10, 'Cashier', false), {
    allowed: true,
    needsApproval: false,
  });
  assert.deepEqual(validateDiscountApproval(15, 10, 'Cashier', false), {
    allowed: false,
    needsApproval: true,
  });
  assert.deepEqual(validateDiscountApproval(15, 10, 'Manager', false), {
    allowed: true,
    needsApproval: true,
  });
});

test('validatePaymentSufficiency blocks underpaid non-credit sales and returns change', () => {
  assert.equal(validatePaymentSufficiency(50, 40, false).valid, false);
  assert.equal(validatePaymentSufficiency(50, 40, true).valid, true);
  assert.deepEqual(validatePaymentSufficiency(50, 60, false), {
    valid: true,
    changeDue: 10,
  });
});

test('validateReturnQty enforces max returnable quantity', () => {
  assert.equal(validateReturnQty(5, 2, 3).valid, true);
  assert.equal(validateReturnQty(5, 2, 4).valid, false);
  assert.equal(validateReturnQty(5, 0, 0).valid, false);
});

test('computeCashVariance calculates expected cash and over/short variance', () => {
  assert.deepEqual(computeCashVariance(200, 540.5, 735.5), {
    expectedCash: 740.5,
    variance: -5,
  });
});

test('isLowStock triggers at or below reorder level', () => {
  assert.equal(isLowStock(10, 12), true);
  assert.equal(isLowStock(12, 12), true);
  assert.equal(isLowStock(13, 12), false);
});

test('PO status transitions and outstanding quantity follow BR-10', () => {
  assert.equal(canTransitionPoStatus('draft', 'approved'), true);
  assert.equal(canTransitionPoStatus('completed', 'cancelled'), false);
  assert.equal(computeOutstandingQty(24, 10, 4), 10);
  assert.equal(computeOutstandingQty(24, 24, 0), 0);
  assert.equal(
    computePoStatusAfterReceipt([{ orderedQty: 24, acceptedQty: 12, cancelledQty: 0 }]),
    'partly_received',
  );
  assert.equal(
    computePoStatusAfterReceipt([{ orderedQty: 24, acceptedQty: 20, cancelledQty: 4 }]),
    'completed',
  );
});

test('validateGrnLine enforces accepted+rejected=delivered, no over-receipt, and rejection reason', () => {
  assert.equal(
    validateGrnLine({ outstandingQty: 20, deliveredQty: 20, acceptedQty: 18, rejectedQty: 2, reason: 'damaged' }).valid,
    true,
  );
  assert.equal(
    validateGrnLine({ outstandingQty: 20, deliveredQty: 20, acceptedQty: 18, rejectedQty: 2 }).valid,
    false,
  );
  assert.equal(
    validateGrnLine({ outstandingQty: 10, deliveredQty: 15, acceptedQty: 15, rejectedQty: 0 }).valid,
    false,
  );
  assert.equal(
    validateGrnLine({ outstandingQty: 20, deliveredQty: 20, acceptedQty: 10, rejectedQty: 5, reason: 'damaged' }).valid,
    false,
  );
});

test('BR-04 separation of duties prevents self-approval', () => {
  assert.equal(canApproveOwnWork(7, 7), false);
  assert.equal(canApproveOwnWork(7, 2), true);
});

test('Table 20 role permission matrix protects profit reports and price edits', () => {
  assert.equal(hasPermission('Cashier', 'reports_profit', 'VIEW'), false);
  assert.equal(hasPermission('Cashier', 'products_prices', 'EDIT'), false);
  assert.equal(hasPermission('Cashier', 'sales_returns', 'EDIT'), true);
  assert.equal(hasPermission('Storekeeper', 'goods_receiving', 'EDIT'), true);
  assert.equal(hasPermission('Storekeeper', 'purchase_orders', 'APPROVE'), false);
  assert.equal(hasPermission('Manager', 'purchase_orders', 'APPROVE'), true);
  assert.equal(hasPermission('Manager', 'reports_profit', 'VIEW'), true);
  assert.equal(hasPermission('Procurement officer', 'suppliers', 'EDIT'), true);
  assert.equal(hasPermission('Administrator', 'users_roles', 'EDIT'), true);
});

test('formatDocNumber pads sequentially and computeSupplierOtif calculates percentage', () => {
  assert.equal(formatDocNumber('R', 101), 'R-000101');
  assert.equal(formatDocNumber('GRN', 30), 'GRN-000030');
  assert.equal(
    computeSupplierOtif([
      { expectedDate: '2026-12-10', completedAt: '2026-12-09', allLinesFull: true },
      { expectedDate: '2026-12-10', completedAt: '2026-12-12', allLinesFull: true },
      { expectedDate: '2026-12-10', completedAt: '2026-12-10', allLinesFull: false },
    ]),
    33.33,
  );
});

test('Table 21 getAllowedReports restricts reports accurately for every role', () => {
  assert.deepEqual(getAllowedReports('Administrator'), [
    'sales',
    'best_sellers',
    'stock',
    'valuation',
    'purchases',
    'supplier_performance',
    'gross_profit',
  ]);
  assert.deepEqual(getAllowedReports('Manager'), [
    'sales',
    'best_sellers',
    'stock',
    'valuation',
    'purchases',
    'supplier_performance',
    'gross_profit',
  ]);
  assert.deepEqual(getAllowedReports('Cashier'), ['sales']);
  assert.deepEqual(getAllowedReports('Storekeeper'), ['stock']);
  assert.deepEqual(getAllowedReports('Procurement officer'), ['purchases', 'supplier_performance']);
});

