# IS GP-9 End Year Project / Retail ERP

An integrated sales, POS, inventory, supplier, procurement, goods receiving, and operational reporting system for small and medium-sized retail businesses.

## Modules

- **Users & Roles** — Firebase Authentication (Google Sign-In), five built-in retail roles (`Administrator`, `Manager`, `Cashier`, `Storekeeper`, `Procurement officer`), user activation/deactivation, workspace settings, and read-only audit log.
- **Products & Categories** — Unique SKU/barcode codes, pricing controls, reorder thresholds, CSV import/export, and soft deactivation.
- **Sales & POS** — Fast lookup/cart checkout, configurable tax & discount limits, idempotent transaction posting, printable receipts, returns/refunds, and daily cash sessions with variance tracking.
- **Inventory** — Immutable `stock_movements` ledger, live balance calculation, low-stock reorder alerts, physical stock counts, and approval-gated adjustments.
- **Suppliers** — Supplier directory, lead times, active/inactive status, and order/receiving history.
- **Procurement** — Purchase requests (PR) and purchase orders (PO) with status workflow enforcement and separation of duties (requesters cannot approve their own requests).
- **Goods Receiving** — Goods received notes (GRN) linked to approved POs, tracking delivered, accepted, and rejected quantities with duplicate-post protection.
- **Reports & Dashboard** — Role-scoped KPIs plus seven operational reports (sales, best sellers, current/low stock, valuation, purchases, supplier OTIF, and gross profit) with CSV export and print views.

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4, Recharts, Lucide React
- **Backend:** Express, TypeScript (`tsx`), Zod validation
- **Database:** PostgreSQL with Drizzle ORM (23 relational tables)
- **Authentication:** Firebase Authentication (client SDK) & Firebase Admin SDK (server token verification)

## Getting Started

### Prerequisites

- Node.js 20+
- A PostgreSQL database (version 14+)
- A Firebase project with Google Sign-In enabled

### Environment Variables

Copy `.env.example` to `.env` and fill in your PostgreSQL connection values:

```bash
cp .env.example .env
```

Required variables:

| Variable | Description |
| --- | --- |
| `PORT` | HTTP server port (defaults to `3000`) |
| `SQL_HOST` | PostgreSQL host |
| `SQL_DB_NAME` | PostgreSQL database name |
| `SQL_USER` | Application database user |
| `SQL_PASSWORD` | Application database password |
| `SQL_ADMIN_USER` | Admin user for schema pushes (`db:push`) |
| `SQL_ADMIN_PASSWORD` | Admin password for schema pushes (`db:push`) |

Firebase is used **for Authentication only** (all ERP data is stored in PostgreSQL; no Firestore database or service account private key is required). To use your own Firebase project, either update `firebase-applet-config.json` or set these environment variables (they override the JSON file):

- `FIREBASE_PROJECT_ID` (server ID token verification; defaults to `VITE_FIREBASE_PROJECT_ID` if omitted)
- `VITE_FIREBASE_API_KEY`
- `VITE_FIREBASE_AUTH_DOMAIN`
- `VITE_FIREBASE_PROJECT_ID`
- `VITE_FIREBASE_STORAGE_BUCKET` (optional)
- `VITE_FIREBASE_MESSAGING_SENDER_ID` (optional)
- `VITE_FIREBASE_APP_ID`
- `VITE_FIREBASE_MEASUREMENT_ID` (optional)

If you switch an existing PostgreSQL database to a different Firebase project, clear the old `uid` values (`UPDATE users SET uid = NULL;`) so existing staff emails can re-link to their new Firebase UIDs on their next Google Sign-In.

### Install, Push Schema, and Run

```bash
npm install
npm run db:push
npm run dev
```

The workspace initializes cleanly with the 5 required roles and neutral default settings (`My Retail Store`) — no fake products, suppliers, or transactions are seeded. The first Google-authenticated user automatically receives the `Administrator` role; afterwards, access is strictly invite-only and an Administrator must add each staff member's Google email under **Administration → Users & roles** before they can sign in.

### Production Build

```bash
npm run build
NODE_ENV=production npm start
```

### Deploy from GitHub

This repository includes a production `Dockerfile` and supports standard `DATABASE_URL` PostgreSQL connection strings (with automatic SSL for remote hosts), so you can connect your GitHub repo directly to **Railway**, **Render**, **Fly.io**, or **Google Cloud Run**:

1. **Create a PostgreSQL database** on your chosen host and copy its `DATABASE_URL`.
2. **Create a new web service** connected to this GitHub repository (it will detect `Dockerfile` automatically).
3. **Set environment variables** on the service:
   - `NODE_ENV=production`
   - `PORT=3000` (or use the port your host injects)
   - `DATABASE_URL=<your PostgreSQL connection string>`
4. **Push the database schema** once after creating the database:
   ```bash
   DATABASE_URL="<your PostgreSQL connection string>" npm run db:push
   ```
5. **Authorize your deployed domain for Google Sign-In:** In **Firebase Console → Authentication → Settings → Authorized domains**, add your new live hostname (for example `your-app.onrender.com` or `your-app.up.railway.app`).

The server exposes a health check endpoint at `GET /api/health`.

### Scripts

- `npm run dev` — Start development server (Express + Vite middleware on port 3000)
- `npm run build` — Build frontend bundle into `dist/`
- `npm start` — Run server (`tsx server.ts`)
- `npm run lint` — Type-check with TypeScript (`tsc --noEmit`)
- `npm test` — Run unit tests for core ERP business rules (`src/lib/erp-rules.test.ts`)
- `npm run db:push` — Push Drizzle schema changes to PostgreSQL

## License

Apache-2.0
