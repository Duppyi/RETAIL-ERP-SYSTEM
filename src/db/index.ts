import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

function buildPoolConfig() {
  const databaseUrl = process.env['DATABASE_URL'];
  if (databaseUrl) {
    const disableSsl =
      databaseUrl.includes('localhost') ||
      databaseUrl.includes('127.0.0.1') ||
      databaseUrl.includes('.railway.internal') ||
      databaseUrl.includes('sslmode=disable') ||
      process.env['DATABASE_SSL'] === 'false';
    return {
      connectionString: databaseUrl,
      ...(disableSsl ? {} : { ssl: { rejectUnauthorized: false } }),
      max: 10,
      connectionTimeoutMillis: 15000,
    };
  }

  return {
    host: process.env['SQL_HOST'],
    user: process.env['SQL_USER'],
    password: process.env['SQL_PASSWORD'],
    database: process.env['SQL_DB_NAME'],
    max: 10,
    connectionTimeoutMillis: 15000,
  };
}

export const createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool(buildPoolConfig());

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

const pool = createPool();
export const db = drizzle(pool, { schema });
export { pool };
