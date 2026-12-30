import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { requireAuth } from './src/middleware/auth.ts';
import { attachAppUser } from './src/server/context.ts';
import { adminRouter } from './src/server/routes/admin.ts';
import { catalogRouter } from './src/server/routes/catalog.ts';
import { salesRouter } from './src/server/routes/sales.ts';
import { inventoryRouter } from './src/server/routes/inventory.ts';
import { procurementRouter } from './src/server/routes/procurement.ts';
import { reportsRouter } from './src/server/routes/reports.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT ?? 3000);
const isProduction = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));

  // Unauthenticated lightweight liveness check
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // Protected ERP v1 API routes (Firebase ID token + active DB user resolution)
  const apiV1 = express.Router();
  apiV1.use(requireAuth, attachAppUser);
  apiV1.use(adminRouter);
  apiV1.use(catalogRouter);
  apiV1.use(salesRouter);
  apiV1.use(inventoryRouter);
  apiV1.use(procurementRouter);
  apiV1.use(reportsRouter);
  app.use('/api/v1', apiV1);

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`IS GP-9 End Year Project / Retail ERP running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
