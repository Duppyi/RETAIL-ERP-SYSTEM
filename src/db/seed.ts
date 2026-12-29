import { db } from './index.ts';
import { appSettings, roles } from './schema.ts';

let seedPromise: Promise<void> | null = null;

export async function ensureSeeded(): Promise<void> {
  if (!seedPromise) {
    seedPromise = runSeed().catch((err) => {
      seedPromise = null;
      throw err;
    });
  }
  return seedPromise;
}

async function runSeed(): Promise<void> {
  // Always ensure the 5 required proposal roles exist
  const roleDefs = [
    { name: 'Administrator', description: 'Users, roles, settings, oversight, and audit logs' },
    { name: 'Manager', description: 'Approvals, price overrides, stock adjustments, and reports' },
    { name: 'Cashier', description: 'POS checkout, receipts, returns, and daily cash closing' },
    { name: 'Storekeeper', description: 'Goods receiving (GRN), stock counts, and reorder requests' },
    { name: 'Procurement officer', description: 'Suppliers, purchase requests, and purchase orders' },
  ];

  for (const r of roleDefs) {
    await db
      .insert(roles)
      .values(r)
      .onConflictDoNothing({ target: roles.name });
  }

  // Default neutral workspace configuration (no business type or sample data assumed)
  const defaultSettingPairs = [
    { key: 'businessName', value: 'My Retail Store' },
    { key: 'currency', value: 'USD' },
    { key: 'taxRate', value: '0.15' },
    { key: 'maxCashierDiscountPct', value: '10' },
    { key: 'poDualApprovalThreshold', value: '5000' },
    { key: 'returnWindowDays', value: '30' },
    { key: 'allowCreditSales', value: 'false' },
    { key: 'allowNegativeStockOverride', value: 'false' },
  ];

  for (const s of defaultSettingPairs) {
    await db.insert(appSettings).values(s).onConflictDoNothing({ target: appSettings.key });
  }
}
