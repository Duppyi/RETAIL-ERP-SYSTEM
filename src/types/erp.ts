import type { RoleName } from '../lib/erp-rules.ts';

export type ModuleKey =
  | 'dashboard'
  | 'pos'
  | 'sales'
  | 'products'
  | 'inventory'
  | 'suppliers'
  | 'procurement'
  | 'receiving'
  | 'reports'
  | 'admin';

export interface AppUser {
  id: number;
  uid: string | null;
  username: string;
  email: string;
  fullName: string;
  roleId: number;
  roleName: RoleName;
  isActive: boolean;
  lastLoginAt?: string | null;
  createdAt?: string;
}

export interface ErpSettings {
  businessName: string;
  currency: string;
  taxRate: number;
  maxCashierDiscountPct: number;
  poDualApprovalThreshold: number;
  returnWindowDays: number;
  allowCreditSales: boolean;
  allowNegativeStockOverride: boolean;
}

export interface RoleRecord {
  id: number;
  name: RoleName;
  description: string | null;
}

export interface CategoryRecord {
  id: number;
  name: string;
  isActive: boolean;
}

export interface ProductRecord {
  id: number;
  categoryId: number;
  categoryName: string;
  code: string;
  name: string;
  unit: string;
  costPrice: number | null;
  sellingPrice: number;
  reorderLevel: number;
  stockBalance: number;
  lowStock: boolean;
  status: 'active' | 'inactive';
  updatedAt: string;
}

export interface SupplierRecord {
  id: number;
  name: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  leadTimeDays: number;
  status: 'active' | 'inactive';
  orderCount: number;
  openOrderCount: number;
  totalSpend: number;
  otifPct: number | null;
}

export interface CashSessionRecord {
  id: number;
  sessionNo: string;
  userId: number;
  cashierName: string;
  openedAt: string;
  openingFloat: number;
  closedAt: string | null;
  expectedCash: number | null;
  countedCash: number | null;
  variance: number | null;
  varianceReason: string | null;
  reviewedAt: string | null;
  status: 'open' | 'closed' | 'reviewed';
  liveCashSales: number;
}

export interface SaleSummary {
  id: number;
  receiptNo: string;
  userId: number;
  cashierName: string;
  soldAt: string;
  subtotal: number;
  discountTotal: number;
  taxRate: number;
  taxTotal: number;
  total: number;
  status: 'completed' | 'part_returned' | 'returned';
  payments: Array<{ method: string; amount: number; reference: string | null }>;
}

export interface SaleDetailResponse {
  sale: Omit<SaleSummary, 'payments'>;
  items: Array<{
    id: number;
    productId: number;
    code: string;
    name: string;
    unit: string;
    quantity: number;
    returnedQty: number;
    unitPrice: number;
    unitCost: number | null;
    discount: number;
    tax: number;
  }>;
  payments: Array<{ id: number; method: string; amount: number; paidAt: string; reference: string | null }>;
  returns: Array<{ id: number; returnNo: string; reason: string; refundTotal: number; refundMethod: string; returnedAt: string }>;
}

export interface StockBalanceRow {
  id: number;
  code: string;
  name: string;
  categoryName: string;
  unit: string;
  balance: number;
  reorderLevel: number;
  lowStock: boolean;
  costPrice: number | null;
  stockValue: number | null;
  status: string;
}

export interface StockMovementRow {
  id: number;
  productId: number;
  productCode: string;
  productName: string;
  unit: string;
  actorName: string;
  type: string;
  quantity: number;
  sourceType: string;
  sourceLineId: number;
  reason: string | null;
  movedAt: string;
}

export interface StockCountRecord {
  id: number;
  countNo: string;
  createdBy: number;
  createdByName: string;
  approvedBy: number | null;
  approvedAt: string | null;
  status: 'submitted' | 'approved' | 'rejected';
  notes: string | null;
  decisionReason: string | null;
  createdAt: string;
  lines: Array<{
    id: number;
    productId: number;
    productCode: string;
    productName: string;
    unit: string;
    systemQty: number;
    countedQty: number;
    varianceQty: number;
    reason: string | null;
  }>;
}

export interface PurchaseRequestRecord {
  id: number;
  prNo: string;
  requestedBy: number;
  requestedByName: string;
  supplierId: number | null;
  supplierName: string | null;
  status: 'submitted' | 'approved' | 'rejected' | 'ordered' | 'cancelled';
  notes: string | null;
  decisionByName: string | null;
  decisionAt: string | null;
  decisionReason: string | null;
  createdAt: string;
  items: Array<{
    id: number;
    productId: number;
    productCode: string;
    productName: string;
    unit: string;
    requestedQty: number;
    estimatedUnitPrice: number;
  }>;
}

export interface PurchaseOrderRecord {
  id: number;
  poNo: string;
  prId: number | null;
  supplierId: number;
  supplierName: string;
  createdBy: number;
  createdByName: string;
  approvedBy: number | null;
  approvedByName: string | null;
  orderDate: string;
  expectedDate: string | null;
  status: 'draft' | 'approved' | 'partly_received' | 'completed' | 'cancelled';
  notes: string | null;
  cancelReason: string | null;
  totalAmount: number;
  items: Array<{
    id: number;
    productId: number;
    productCode: string;
    productName: string;
    unit: string;
    orderedQty: number;
    acceptedQty: number;
    cancelledQty: number;
    outstandingQty: number;
    unitPrice: number;
    lineTotal: number;
  }>;
}

export interface GrnRecord {
  id: number;
  grnNo: string;
  poId: number;
  poNo: string;
  supplierName: string;
  receivedByName: string;
  receivedAt: string;
  status: string;
  notes: string | null;
  items: Array<{
    id: number;
    poItemId: number;
    productId: number;
    productCode: string;
    productName: string;
    unit: string;
    deliveredQty: number;
    acceptedQty: number;
    rejectedQty: number;
    reason: string | null;
  }>;
}

export interface AuditEventRecord {
  id: number;
  actorName: string;
  action: string;
  entityType: string;
  entityId: string | null;
  summary: string;
  createdAt: string;
}

export interface SearchResultItem {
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
  module: ModuleKey;
}

export interface DashboardData {
  currency: string;
  canSeeProfit: boolean;
  canSeeSales?: boolean;
  canSeeProcurement?: boolean;
  canSeeReceiving?: boolean;
  canSeeCounts?: boolean;
  canSeeAudit?: boolean;
  kpis: {
    todaySales: number | null;
    todayOrders: number | null;
    sales10d: number | null;
    grossProfit10d: number | null;
    inventoryValue: number | null;
    lowStockCount: number;
    pendingPrCount: number | null;
    pendingCountApprovals: number | null;
    openPoCount: number | null;
    readyToReceiveCount: number | null;
  };
  lowStockItems: Array<{
    id: number;
    code: string;
    name: string;
    unit: string;
    balance: number;
    reorderLevel: number;
  }>;
  salesTrend: Array<{ day: string; netSales: number; orders: number }>;
  recentSales: Array<{ id: number; receiptNo: string; total: number; status: string; soldAt: string }>;
  recentAudit: AuditEventRecord[];
}
