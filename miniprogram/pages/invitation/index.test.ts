import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';

import { ApiError, apiClient } from '../../services/api';

interface InvitationHarness {
  data: {
    token: string;
    loading: boolean;
    applied: boolean;
    applicationId: string;
    hasSession: boolean;
    errorMessage: string;
  };
  setData(patch: Record<string, unknown>): void;
  onLoad(options: Record<string, string>): void;
  apply(): Promise<void>;
}

let definition: InvitationHarness;
let switched = '';
const originalApply = apiClient.applyInvitation;
const originalHasSession = apiClient.hasSession;

before(async () => {
  (globalThis as unknown as Record<string, unknown>).wx = {
    switchTab: ({ url }: { url: string }) => {
      switched = url;
    },
  };
  (globalThis as unknown as Record<string, unknown>).Page = (value: InvitationHarness) => {
    definition = value;
  };
  await import('./index');
});

beforeEach(() => {
  switched = '';
  apiClient.hasSession = () => true;
});

after(() => {
  apiClient.applyInvitation = originalApply;
  apiClient.hasSession = originalHasSession;
});

function harness(): InvitationHarness {
  const page = Object.create(definition) as InvitationHarness;
  page.data = structuredClone(definition.data);
  page.setData = function (patch) {
    Object.assign(this.data, patch);
  };
  return page;
}

describe('邀请申请落地页', () => {
  it('只保留 token 和申请状态，不保存或展示任何旅行内容', async () => {
    apiClient.applyInvitation = async (token) => {
      assert.equal(token, 'secret-token');
      return { id: 'application-1', status: 'pending', expiresAt: '2026-12-27T00:00:00.000Z' };
    };
    const page = harness();
    page.onLoad({ token: 'secret-token' });
    assert.equal(page.data.hasSession, true);
    assert.equal('trip' in page.data, false);
    assert.equal('tripName' in page.data, false);
    assert.equal('destinationName' in page.data, false);
    await page.apply();
    assert.equal(page.data.applied, true);
    assert.equal(page.data.applicationId, 'application-1');
    assert.equal(page.data.errorMessage, '');
  });

  it('过期和网络失败保留邀请上下文，可重试且不伪装已申请', async () => {
    const page = harness();
    page.onLoad({ token: 'still-present' });
    apiClient.applyInvitation = async () => {
      throw new ApiError('INVITATION_EXPIRED', '邀请已过期', 409);
    };
    await page.apply();
    assert.equal(page.data.token, 'still-present');
    assert.equal(page.data.applied, false);
    assert.match(page.data.errorMessage, /重新邀请/);
    apiClient.applyInvitation = async () => {
      throw new ApiError('NETWORK_ERROR', '网络连接失败', 0);
    };
    await page.apply();
    assert.equal(page.data.token, 'still-present');
    assert.equal(page.data.loading, false);
    assert.match(page.data.errorMessage, /网络连接失败/);
  });

  it('未登录或 401 前往登录，不调用申请接口泄露无效凭据', async () => {
    apiClient.hasSession = () => false;
    let calls = 0;
    apiClient.applyInvitation = async () => {
      calls += 1;
      throw new Error('不应调用');
    };
    const page = harness();
    page.onLoad({ token: 'secret-token' });
    await page.apply();
    assert.equal(calls, 0);
    assert.equal(switched, '/pages/profile/index');
  });
});
