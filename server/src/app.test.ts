import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import type { FastifyInstance } from 'fastify';

import { buildApp } from './app.js';
import { loadConfig } from './config.js';

describe('Fastify 最小服务', () => {
  let app: FastifyInstance;

  before(async () => {
    app = await buildApp(loadConfig({ NODE_ENV: 'test' }));
  });

  after(async () => {
    await app.close();
  });

  it('健康检查返回服务状态和有效时间', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });
    const body = response.json<{ status: string; service: string; time: string }>();

    assert.equal(response.statusCode, 200);
    assert.equal(body.status, 'ok');
    assert.equal(body.service, 'totravel-server');
    assert.ok(Number.isFinite(Date.parse(body.time)));
  });

  it('未知接口返回统一 404 错误结构', async () => {
    const response = await app.inject({ method: 'GET', url: '/does-not-exist' });
    const body = response.json<{
      error: { code: string; message: string; requestId: string };
    }>();

    assert.equal(response.statusCode, 404);
    assert.equal(body.error.code, 'NOT_FOUND');
    assert.equal(body.error.message, '接口不存在');
    assert.ok(body.error.requestId.length > 0);
  });

  it('畸形 JSON 返回统一 400 错误结构', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/',
      headers: { 'content-type': 'application/json' },
      payload: '{"broken"',
    });

    assert.equal(response.statusCode, 400);
    assert.equal(response.json().error.code, 'INVALID_REQUEST');
  });

  it('未预期异常不泄露内部错误详情', async () => {
    const errorApp = await buildApp(loadConfig({ NODE_ENV: 'test' }));
    try {
      errorApp.get('/test-error', async () => {
        throw new Error('sensitive database detail');
      });
      const response = await errorApp.inject({ method: 'GET', url: '/test-error' });

      assert.equal(response.statusCode, 500);
      assert.deepEqual(response.json().error, {
        code: 'INTERNAL_ERROR',
        message: '服务器内部错误',
        requestId: response.json().error.requestId,
      });
      assert.ok(!response.body.includes('sensitive database detail'));
    } finally {
      await errorApp.close();
    }
  });
});
