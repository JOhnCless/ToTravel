import { createDbPool } from '../src/db.js';

const expectedTables = [
  'users',
  'auth_identities',
  'sessions',
  'trips',
  'memberships',
  'invitations',
  'places',
  'trip_days',
  'activities',
  'checkins',
  'checkin_photos',
  'checkin_companions',
  'audit_events',
  'idempotency_records',
  'cleanup_runs',
  'cleanup_failures',
] as const;

async function main() {
  const pool = createDbPool();

  try {
    const serverVersion = await pool.query<{ version: string }>('SELECT version() AS version');
    console.log(`PostgreSQL: ${serverVersion.rows[0].version}`);

    const postgis = await pool.query<{ version: string }>('SELECT PostGIS_Version() AS version');
    console.log(`PostGIS: ${postgis.rows[0].version}`);

    const tables = await pool.query<{ table_name: string }>(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name = ANY($1::text[])
       ORDER BY table_name`,
      [expectedTables],
    );

    const actualTables = new Set(tables.rows.map((row) => row.table_name));
    const missingTables = expectedTables.filter((tableName) => !actualTables.has(tableName));

    if (missingTables.length > 0) {
      throw new Error(`缺少核心表: ${missingTables.join(', ')}`);
    }

    console.log(`核心表（${actualTables.size}/${expectedTables.length} 张）:`);
    for (const row of tables.rows) {
      console.log(`  - ${row.table_name}`);
    }

    console.log('数据库连通性、PostGIS 与迁移结果验证通过');
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error('数据库验证失败:', error);
  process.exit(1);
});
