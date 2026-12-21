import 'dotenv/config';

import pg from 'pg';

const { Pool } = pg;

export type DbPool = pg.Pool;

export function loadDatabaseUrl(environment: NodeJS.ProcessEnv = process.env): string {
  const url = environment.DATABASE_URL;
  if (!url) {
    throw new Error('DATABASE_URL 未配置，请检查 server/.env');
  }
  return url;
}

export function createDbPool(url: string = loadDatabaseUrl()): DbPool {
  return new Pool({
    connectionString: url,
    max: 5,
  });
}
