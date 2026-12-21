import 'dotenv/config';

import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { runner } from 'node-pg-migrate';
import pg from 'pg';

const { Client } = pg;

async function main() {
  const sourceValue = process.env.DATABASE_URL;
  if (!sourceValue) throw new Error('DATABASE_URL 未配置，无法验证干净数据库');
  const source = new URL(sourceValue);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(source.hostname)) {
    throw new Error('干净数据库验证仅允许本机回环地址');
  }
  const databaseName = `totravel_clean_${randomUUID().replaceAll('-', '')}`;
  const adminUrl = new URL(source);
  adminUrl.pathname = '/postgres';
  const admin = new Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  let created = false;
  try {
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    created = true;
    const databaseUrl = new URL(source);
    databaseUrl.pathname = `/${databaseName}`;
    await runner({
      databaseUrl: databaseUrl.toString(),
      dir: fileURLToPath(new URL('../migrations', import.meta.url)),
      direction: 'up',
      migrationsTable: 'pgmigrations',
      schema: 'public',
    });
    const verification = new Client({ connectionString: databaseUrl.toString() });
    await verification.connect();
    try {
      const migrations = await verification.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM pgmigrations',
      );
      const tables = await verification.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM information_schema.tables
         WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
      );
      const extensions = await verification.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM pg_extension WHERE extname = 'postgis'`,
      );
      if (migrations.rows[0].count !== 12 || extensions.rows[0].count !== 1) {
        throw new Error('干净数据库迁移数量或 PostGIS 扩展不符合预期');
      }
      console.log(
        JSON.stringify({
          emptyDatabaseCreated: true,
          migrations: migrations.rows[0].count,
          baseTablesIncludingMigrationMetadata: tables.rows[0].count,
          postgis: true,
          temporaryDatabaseRemovedAfterVerification: true,
        }),
      );
    } finally {
      await verification.end();
    }
  } finally {
    if (created) await admin.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
    await admin.end();
    console.log('临时干净数据库已删除');
  }
}

main().catch((error: unknown) => {
  console.error('干净数据库验证失败:', error instanceof Error ? error.message : error);
  process.exit(1);
});
