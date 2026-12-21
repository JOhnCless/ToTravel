import 'dotenv/config';

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { runner } from 'node-pg-migrate';
import pg from 'pg';

const { Client } = pg;

async function main() {
  const sourceValue = process.env.DATABASE_URL;
  if (!sourceValue) {
    throw new Error('DATABASE_URL 未配置，无法创建本机测试数据库');
  }
  const source = new URL(sourceValue);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(source.hostname)) {
    throw new Error('测试数据库初始化仅允许本机回环地址');
  }
  const sourceName = source.pathname.replace(/^\//, '');
  if (!/^[a-z][a-z0-9_]*$/.test(sourceName)) {
    throw new Error('开发数据库名称不符合本机测试库命名约束');
  }
  const testName = `${sourceName.replace(/_test$/, '')}_test`;
  const testUrl = new URL(source);
  testUrl.pathname = `/${testName}`;

  const adminUrl = new URL(source);
  adminUrl.pathname = '/postgres';
  const client = new Client({ connectionString: adminUrl.toString() });
  await client.connect();
  try {
    const existing = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [testName]);
    if (existing.rowCount === 0) {
      await client.query(`CREATE DATABASE "${testName}"`);
      console.log(`本机测试数据库已创建: ${testName}`);
    }
  } finally {
    await client.end();
  }

  await runner({
    databaseUrl: testUrl.toString(),
    dir: fileURLToPath(new URL('../migrations', import.meta.url)),
    direction: 'up',
    migrationsTable: 'pgmigrations',
    schema: 'public',
  });

  const envPath = fileURLToPath(new URL('../.env', import.meta.url));
  const env = await readFile(envPath, 'utf8');
  const line = `TEST_DATABASE_URL=${testUrl.toString()}`;
  const updated = /^TEST_DATABASE_URL=.*$/m.test(env)
    ? env.replace(/^TEST_DATABASE_URL=.*$/m, line)
    : `${env.trimEnd()}\n${line}\n`;
  await writeFile(envPath, updated, { encoding: 'utf8', mode: 0o600 });
  console.log(`本机测试数据库迁移完成: ${testName}`);
}

main().catch((error: unknown) => {
  console.error('测试数据库初始化失败:', error instanceof Error ? error.message : error);
  process.exit(1);
});
