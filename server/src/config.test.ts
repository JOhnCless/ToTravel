import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { loadConfig } from './config.js';
import { loadDatabaseUrl } from './db.js';

describe('环境配置', () => {
  it('使用本地开发默认值并转换端口', () => {
    assert.deepEqual(loadConfig({ PORT: '7200' }), {
      NODE_ENV: 'development',
      HOST: '0.0.0.0',
      PORT: 7200,
      WECHAT_API_BASE_URL: 'https://api.weixin.qq.com',
      WECHAT_TIMEOUT_MS: 5000,
      ACCESS_TOKEN_TTL_SECONDS: 7200,
      REFRESH_TOKEN_TTL_SECONDS: 2592000,
      TENCENT_LOCATION_API_BASE_URL: 'https://apis.map.qq.com',
      TENCENT_LOCATION_TIMEOUT_MS: 5000,
      OBJECT_STORAGE_REGION: 'us-east-1',
      OBJECT_STORAGE_PRESIGN_TTL_SECONDS: 300,
      OBJECT_STORAGE_MAX_PHOTO_BYTES: 10485760,
      CLEANUP_ENABLED: true,
      CLEANUP_BATCH_SIZE: 50,
      CLEANUP_MAX_BATCHES_PER_RUN: 10,
      CLEANUP_INTERVAL_MS: 3600000,
      CLEANUP_RETRY_BASE_SECONDS: 60,
      CLEANUP_RETRY_MAX_SECONDS: 3600,
    });
  });

  it('拒绝无效端口', () => {
    assert.throws(() => loadConfig({ PORT: '70000' }));
    assert.throws(() => loadConfig({ PORT: 'not-a-number' }));
  });

  it('读取数据库地址且不允许缺失', () => {
    const url = 'postgres://totravel:local-only@127.0.0.1:5432/totravel';
    assert.equal(loadDatabaseUrl({ DATABASE_URL: url }), url);
    assert.throws(() => loadDatabaseUrl({}), /DATABASE_URL 未配置/);
  });
});
