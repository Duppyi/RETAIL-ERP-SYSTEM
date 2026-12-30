// Pure ERP domain rules, calculations, RBAC matrix (Table 20), and state transitions.
// Decoupled from React and database I/O so they can be unit-tested with node:test.

export type RoleName =
  | 'Administrator'
  | 'Manager'
  | 'Cashier'
  | 'Storekeeper'
  | 'Procurement officer';

export type AccessLevel = 'NONE' | 'VIEW' | 'EDIT' | 'APPROVE' | 'OWN';

export type ErpFunction =
  | 'users_roles'
  | 'products_prices'
  | 'sales_returns'
  | 'cash_closing'
  | 'stock_counts'
  | 'suppliers'
  | 'purchase_requests'
  | 'purchase_orders'
  | 'goods_receiving'
  | 'reports_all'
  | 'reports_profit'
  | 'audit_log'
  | 'settings';

// Faithful to Table 20: Role permission matrix in the proposal (p.19)
export const ROLE_PERMISSIONS: Record<RoleName, Record<ErpFunction, AccessLevel[]>> = {
  Administrator: {
    users_roles: ['VIEW', 'EDIT'],
    products_prices: ['VIEW', 'EDIT'],
    sales_returns: ['VIEW', 'EDIT', 'APPROVE'],
    cash_closing: ['VIEW', 'EDIT', 'APPROVE'],
    stock_counts: ['VIEW', 'EDIT', 'APPROVE'],
    suppliers: ['VIEW', 'EDIT'],
    purchase_requests: ['VIEW', 'EDIT', 'APPROVE'],
    purchase_orders: ['VIEW', 'EDIT', 'APPROVE'],
    goods_receiving: ['VIEW', 'EDIT', 'APPROVE'],
    reports_all: ['VIEW'],
    reports_profit: ['VIEW'],
    audit_log: ['VIEW'],
    settings: ['VIEW', 'EDIT'],
  },
  Manager: {
    users_roles: ['VIEW'],
    products_prices: ['VIEW', 'EDIT', 'APPROVE'],
    sales_returns: ['VIEW', 'APPROVE'],
    cash_closing: ['VIEW', 'APPROVE'],
    stock_counts: ['VIEW', 'APPROVE'],
    suppliers: ['VIEW'],
    purchase_requests: ['VIEW', 'APPROVE'],
    purchase_orders: ['VIEW', 'APPROVE'],
    goods_receiving: ['VIEW', 'APPROVE'],
    reports_all: ['VIEW'],
    reports_profit: ['VIEW'],
    audit_log: ['VIEW'],
    settings: ['VIEW'],
  },
  Cashier: {
    users_roles: ['NONE'],
    products_prices: ['VIEW'],
    sales_returns: ['VIEW', 'EDIT'],
    cash_closing: ['VIEW', 'EDIT'],
    stock_counts: ['NONE'],
    suppliers: ['NONE'],
    purchase_requests: ['NONE'],
    purchase_orders: ['NONE'],
    goods_receiving: ['NONE'],
    reports_all: ['OWN'],
    reports_profit: ['NONE'],
    audit_log: ['NONE'],
    settings: ['NONE'],
  },
  Storekeeper: {
    users_roles: ['NONE'],
    products_prices: ['VIEW'],
    sales_returns: ['NONE'],
    cash_closing: ['NONE'],
    stock_counts: ['VIEW', 'EDIT'],
    suppliers: ['VIEW'],
    purchase_requests: ['VIEW', 'EDIT'],
    purchase_orders: ['VIEW'],
    goods_receiving: ['VIEW', 'EDIT'],
    reports_all: ['OWN'],
    reports_profit: ['NONE'],
    audit_log: ['NONE'],
    settings: ['NONE'],
  },
  'Procurement officer': {
    users_roles: ['NONE'],
    products_prices: ['VIEW'],
    sales_returns: ['NONE'],
    cash_closing: ['NONE'],
    stock_counts: ['VIEW'],
    suppliers: ['VIEW', 'EDIT'],
    purchase_requests: ['VIEW', 'EDIT'],
    purchase_orders: ['VIEW', 'EDIT'],
    goods_receiving: ['VIEW'],
    reports_all: ['OWN'],
    reports_profit: ['NONE'],
    audit_log: ['NONE'],
    settings: ['NONE'],
  },
};

export function hasPermission(role: RoleName, fn: ErpFunction, needed: AccessLevel): boolean {
  const levels = ROLE_PERMISSIONS[role]?.[fn] ?? [];
  return levels.includes(needed);
}

export type ReportKey =
  | 'sales'
  | 'best_sellers'
  | 'stock'
  | 'valuation'
  | 'purchases'
  | 'supplier_performance'
  | 'gross_profit';

// Faithful to Table 21 (p.19) and Table 22 (p.20) report access by role
export function getAllowedReports(role: RoleName): ReportKey[] {
  if (role === 'Administrator' || role === 'Manager') {
    return [
      'sales',
      'best_sellers',
      'stock',
      'valuation',
      'purchases',
      'supplier_performance',
      'gross_profit',
    ];
  }
  if (role === 'Cashier') {
    return ['sales'];
  }
  if (role === 'Storekeeper') {
    return ['stock'];
  }
  if (role === 'Procurement officer') {
    return ['purchases', 'supplier_performance'];
  }
  return [];
}

export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function roundQty(value: number): number {
  return Math.round((value + Number.EPSILON) * 1000) / 1000;
}

export interface SaleLineInput {
  quantity: number;
  unitPrice: number;
  discount?: number;
}

export interface SaleTotalsResult {
  lines: Array<{
    lineGross: number;
    discount: number;
    netBeforeTax: number;
    tax: number;
    lineTotal: number;
  }>;
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  total: number;
  effectiveDiscountPct: number;
}

// Tax-exclusive calculation matching proposal Section 7.1, 10.3 & Appendix D
export function calculateSaleTotals(
  items: SaleLineInput[],
  taxRate: number,
  cartDiscount = 0,
): SaleTotalsResult {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('A sale must contain at least one item.');
  }
  if (taxRate < 0 || taxRate > 1) {
    throw new Error('Tax rate must be between 0 and 1.');
  }
  if (cartDiscount < 0) {
    throw new Error('Cart discount cannot be negative.');
  }

  let subtotal = 0;
  let lineDiscountSum = 0;

  const preLines = items.map((item) => {
    if (item.quantity <= 0) throw new Error('Line quantity must be greater than zero.');
    if (item.unitPrice < 0) throw new Error('Unit price cannot be negative.');
    const disc = roundMoney(item.discount ?? 0);
    const lineGross = roundMoney(item.quantity * item.unitPrice);
    if (disc < 0) throw new Error('Line discount cannot be negative.');
    if (disc > lineGross) throw new Error('Line discount cannot exceed line subtotal.');
    subtotal = roundMoney(subtotal + lineGross);
    lineDiscountSum = roundMoney(lineDiscountSum + disc);
    return { lineGross, discount: disc, netAfterLineDisc: roundMoney(lineGross - disc) };
  });

  const remainingBase = roundMoney(subtotal - lineDiscountSum);
  if (cartDiscount > remainingBase) {
    throw new Error('Cart discount cannot exceed remaining sale subtotal.');
  }

  let distributedCartDisc = 0;
  const lines = preLines.map((line, idx) => {
    let extraDisc = 0;
    if (cartDiscount > 0 && remainingBase > 0) {
      if (idx === preLines.length - 1) {
        extraDisc = roundMoney(cartDiscount - distributedCartDisc);
      } else {
        extraDisc = roundMoney((line.netAfterLineDisc / remainingBase) * cartDiscount);
        distributedCartDisc = roundMoney(distributedCartDisc + extraDisc);
      }
    }
    const totalDisc = roundMoney(line.discount + extraDisc);
    const netBeforeTax = roundMoney(line.lineGross - totalDisc);
    const tax = roundMoney(netBeforeTax * taxRate);
    const lineTotal = roundMoney(netBeforeTax + tax);
    return { lineGross: line.lineGross, discount: totalDisc, netBeforeTax, tax, lineTotal };
  });

  const discountTotal = roundMoney(lineDiscountSum + cartDiscount);
  const taxTotal = roundMoney(lines.reduce((s, l) => s + l.tax, 0));
  const total = roundMoney(lines.reduce((s, l) => s + l.lineTotal, 0));
  const effectiveDiscountPct = subtotal > 0 ? roundMoney((discountTotal / subtotal) * 100) : 0;

  return { lines, subtotal, discountTotal, taxTotal, total, effectiveDiscountPct };
}

export function validateDiscountApproval(
  effectiveDiscountPct: number,
  maxCashierDiscountPct: number,
  role: RoleName,
  managerApproved: boolean,
): { allowed: boolean; needsApproval: boolean } {
  const needsApproval = effectiveDiscountPct > maxCashierDiscountPct;
  if (!needsApproval) return { allowed: true, needsApproval: false };
  if (role === 'Administrator' || role === 'Manager' || managerApproved) {
    return { allowed: true, needsApproval: true };
  }
  return { allowed: false, needsApproval: true };
}

export function validatePaymentSufficiency(
  totalDue: number,
  paidAmount: number,
  allowCredit: boolean,
): { valid: boolean; changeDue: number; message?: string } {
  const roundedDue = roundMoney(totalDue);
  const roundedPaid = roundMoney(paidAmount);
  if (roundedPaid < 0) {
    return { valid: false, changeDue: 0, message: 'Payment amount cannot be negative.' };
  }
  if (!allowCredit && roundedPaid + 0.001 < roundedDue) {
    return {
      valid: false,
      changeDue: 0,
      message: `Insufficient payment: ${roundedPaid.toFixed(2)} received for total ${roundedDue.toFixed(2)}.`,
    };
  }
  return { valid: true, changeDue: roundMoney(Math.max(0, roundedPaid - roundedDue)) };
}

export function validateReturnQty(
  soldQty: number,
  alreadyReturnedQty: number,
  requestedReturnQty: number,
): { valid: boolean; maxReturnable: number; message?: string } {
  const maxReturnable = roundQty(soldQty - alreadyReturnedQty);
  if (requestedReturnQty <= 0) {
    return { valid: false, maxReturnable, message: 'Return quantity must be greater than zero.' };
  }
  if (requestedReturnQty > maxReturnable + 0.0001) {
    return {
      valid: false,
      maxReturnable,
      message: `Cannot return ${requestedReturnQty}; only ${maxReturnable} remaining returnable.`,
    };
  }
  return { valid: true, maxReturnable };
}

export function computeCashVariance(openingFloat: number, cashSalesNet: number, countedCash: number) {
  const expectedCash = roundMoney(openingFloat + cashSalesNet);
  const variance = roundMoney(countedCash - expectedCash);
  return { expectedCash, variance };
}

export function isLowStock(currentBalance: number, reorderLevel: number): boolean {
  return currentBalance <= reorderLevel;
}

export type PoStatus = 'draft' | 'approved' | 'partly_received' | 'completed' | 'cancelled';

export const ALLOWED_PO_TRANSITIONS: Record<PoStatus, PoStatus[]> = {
  draft: ['approved', 'cancelled'],
  approved: ['partly_received', 'completed', 'cancelled'],
  partly_received: ['partly_received', 'completed', 'cancelled'],
  completed: [],
  cancelled: [],
};

export function canTransitionPoStatus(from: PoStatus, to: PoStatus): boolean {
  return ALLOWED_PO_TRANSITIONS[from]?.includes(to) ?? false;
}

// BR-10: Outstanding = ordered - accepted - cancelled
export function computeOutstandingQty(
  orderedQty: number,
  acceptedQty: number,
  cancelledQty: number,
): number {
  return Math.max(0, roundQty(orderedQty - acceptedQty - cancelledQty));
}

export function validateGrnLine(params: {
  outstandingQty: number;
  deliveredQty: number;
  acceptedQty: number;
  rejectedQty: number;
  reason?: string;
}): { valid: boolean; message?: string } {
  const { outstandingQty, deliveredQty, acceptedQty, rejectedQty, reason } = params;
  if (deliveredQty < 0 || acceptedQty < 0 || rejectedQty < 0) {
    return { valid: false, message: 'Quantities cannot be negative.' };
  }
  if (Math.abs(roundQty(acceptedQty + rejectedQty) - roundQty(deliveredQty)) > 0.0001) {
    return {
      valid: false,
      message: 'Accepted + rejected quantities must equal delivered quantity.',
    };
  }
  if (acceptedQty > outstandingQty + 0.0001) {
    return {
      valid: false,
      message: `Cannot accept ${acceptedQty}; only ${outstandingQty} outstanding on order.`,
    };
  }
  if (rejectedQty > 0 && (!reason || !reason.trim())) {
    return {
      valid: false,
      message: 'A rejection reason is required when any delivered quantity is rejected.',
    };
  }
  return { valid: true };
}

export function computePoStatusAfterReceipt(
  lines: Array<{ orderedQty: number; acceptedQty: number; cancelledQty: number }>,
): PoStatus {
  const totalAccepted = lines.reduce((sum, l) => sum + l.acceptedQty, 0);
  const totalOutstanding = lines.reduce(
    (sum, l) => sum + computeOutstandingQty(l.orderedQty, l.acceptedQty, l.cancelledQty),
    0,
  );
  if (totalOutstanding <= 0.0001) return 'completed';
  if (totalAccepted > 0) return 'partly_received';
  return 'approved';
}

// BR-04: Separation of duties — a requester may not approve their own request or adjustment
export function canApproveOwnWork(requesterId: number, approverId: number): boolean {
  return requesterId !== approverId;
}

export function formatDocNumber(prefix: string, sequenceValue: number, width = 6): string {
  return `${prefix}-${String(sequenceValue).padStart(width, '0')}`;
}

export function computeSupplierOtif(
  orders: Array<{
    expectedDate: string | null;
    completedAt: string | null;
    allLinesFull: boolean;
  }>,
): number | null {
  if (orders.length === 0) return null;
  let onTimeInFull = 0;
  for (const order of orders) {
    const onTime =
      !order.expectedDate || !order.completedAt || order.completedAt.slice(0, 10) <= order.expectedDate.slice(0, 10);
    if (onTime && order.allLinesFull) {
      onTimeInFull += 1;
    }
  }
  return roundMoney((onTimeInFull / orders.length) * 100);
}
