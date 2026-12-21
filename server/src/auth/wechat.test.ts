import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createWechatAuthProvider, WechatAuthError, type WechatAuthConfig } from './wechat.js';

const config: WechatAuthConfig = {
  WECHAT_APP_ID: 'test-app-id',
  WECHAT_APP_SECRET: 'test-app-secret',
  WECHAT_API_BASE_URL: 'https://api.weixin.qq.com',
  WECHAT_TIMEOUT_MS: 1000,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function expectAuthError(
  promise: Promise<unknown>,
  expected: { code: string; statusCode: number; retryable: boolean },
): Promise<void> {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof WechatAuthError);
    assert.equal(error.code, expected.code);
    assert.equal(error.statusCode, expected.statusCode);
    assert.equal(error.retryable, expected.retryable);
    assert.ok(!error.message.includes(config.WECHAT_APP_SECRET!));
    return true;
  });
}

describe('微信身份适配器', () => {
  it('在服务端交换 code 并返回必要身份字段', async () => {
    let requestedUrl: URL | undefined;
    const provider = createWechatAuthProvider(config, {
      fetchImpl: async (input) => {
        requestedUrl = new URL(String(input));
        return jsonResponse({
          openid: 'openid-1',
          session_key: 'session-key-1',
          unionid: 'unionid-1',
          errcode: 0,
        });
      },
    });

    const session = await provider.exchangeCode('temporary-code');

    assert.deepEqual(session, {
      openid: 'openid-1',
      sessionKey: 'session-key-1',
      unionId: 'unionid-1',
    });
    assert.equal(requestedUrl?.pathname, '/sns/jscode2session');
    assert.equal(requestedUrl?.searchParams.get('appid'), config.WECHAT_APP_ID);
    assert.equal(requestedUrl?.searchParams.get('secret'), config.WECHAT_APP_SECRET);
    assert.equal(requestedUrl?.searchParams.get('js_code'), 'temporary-code');
    assert.equal(requestedUrl?.searchParams.get('grant_type'), 'authorization_code');
  });

  it('缺少配置时明确失败且不发送请求', async () => {
    let called = false;
    const provider = createWechatAuthProvider(
      { ...config, WECHAT_APP_ID: undefined, WECHAT_APP_SECRET: undefined },
      {
        fetchImpl: async () => {
          called = true;
          return jsonResponse({});
        },
      },
    );

    await expectAuthError(provider.exchangeCode('code'), {
      code: 'WECHAT_NOT_CONFIGURED',
      statusCode: 503,
      retryable: false,
    });
    assert.equal(called, false);
  });

  it('空 code 在调用微信前被拒绝', async () => {
    const provider = createWechatAuthProvider(config);
    await expectAuthError(provider.exchangeCode('  '), {
      code: 'INVALID_WECHAT_CODE',
      statusCode: 400,
      retryable: false,
    });
  });

  it('映射无效 code', async () => {
    const provider = createWechatAuthProvider(config, {
      fetchImpl: async () => jsonResponse({ errcode: 40029, errmsg: 'invalid code' }),
    });
    await expectAuthError(provider.exchangeCode('bad-code'), {
      code: 'INVALID_WECHAT_CODE',
      statusCode: 401,
      retryable: false,
    });
  });

  it('映射微信高风险登录拦截', async () => {
    const provider = createWechatAuthProvider(config, {
      fetchImpl: async () => jsonResponse({ errcode: 40226, errmsg: 'code blocked' }),
    });
    await expectAuthError(provider.exchangeCode('blocked-code'), {
      code: 'WECHAT_LOGIN_REJECTED',
      statusCode: 403,
      retryable: false,
    });
  });

  it('映射微信限流和系统繁忙', async () => {
    for (const [errcode, expected] of [
      [45011, { code: 'WECHAT_RATE_LIMITED', statusCode: 429, retryable: true }],
      [-1, { code: 'WECHAT_UNAVAILABLE', statusCode: 503, retryable: true }],
    ] as const) {
      const provider = createWechatAuthProvider(config, {
        fetchImpl: async () => jsonResponse({ errcode }),
      });
      await expectAuthError(provider.exchangeCode('code'), expected);
    }
  });

  it('网络错误和异常 HTTP 响应不泄露请求凭据', async () => {
    const networkProvider = createWechatAuthProvider(config, {
      fetchImpl: async () => {
        throw new Error('socket closed');
      },
    });
    await expectAuthError(networkProvider.exchangeCode('code'), {
      code: 'WECHAT_UNAVAILABLE',
      statusCode: 503,
      retryable: true,
    });

    const httpProvider = createWechatAuthProvider(config, {
      fetchImpl: async () => jsonResponse({ error: 'failed' }, 500),
    });
    await expectAuthError(httpProvider.exchangeCode('code'), {
      code: 'WECHAT_UNAVAILABLE',
      statusCode: 503,
      retryable: true,
    });
  });

  it('拒绝缺少 openid 或 session_key 的成功响应', async () => {
    const provider = createWechatAuthProvider(config, {
      fetchImpl: async () => jsonResponse({ errcode: 0, openid: 'openid-only' }),
    });
    await expectAuthError(provider.exchangeCode('code'), {
      code: 'WECHAT_UNAVAILABLE',
      statusCode: 503,
      retryable: true,
    });
  });
});
