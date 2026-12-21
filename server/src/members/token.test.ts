import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { generateInvitationToken, hashInvitationToken } from './token.js';

describe('邀请凭据', () => {
  it('生成 256 位随机 URL 安全 token，重复生成不相同', () => {
    const tokens = new Set(Array.from({ length: 100 }, () => generateInvitationToken()));
    assert.equal(tokens.size, 100);
    for (const token of tokens) {
      assert.match(token, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(Buffer.from(token, 'base64url').length, 32);
    }
  });

  it('数据库摘要是确定性 SHA-256，且不包含明文', () => {
    const token = generateInvitationToken();
    const hash = hashInvitationToken(token);
    assert.equal(hash, hashInvitationToken(token));
    assert.match(hash, /^[0-9a-f]{64}$/);
    assert.equal(hash.includes(token), false);
    assert.notEqual(hashInvitationToken(token), hashInvitationToken(generateInvitationToken()));
  });
});
