import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DomainError } from '../errors.js';
import { gcj02ToWgs84, normalizeToWgs84, wgs84ToGcj02 } from './coordinates.js';
import { createTencentPlaceSearch } from './tencent.js';

const config = {
  TENCENT_LOCATION_KEY: 'server-secret-key',
  TENCENT_LOCATION_API_BASE_URL: 'https://map.test',
  TENCENT_LOCATION_TIMEOUT_MS: 1000,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('腾讯地点搜索适配器', () => {
  it('密钥仅由服务端加入请求，响应规范化为白名单字段和分页', async () => {
    let requested = '';
    const provider = createTencentPlaceSearch(config, {
      fetchImpl: async (input) => {
        requested = String(input);
        return jsonResponse({
          status: 0,
          count: 3,
          data: [
            {
              id: 'place-1',
              title: '西湖',
              address: '杭州市西湖区',
              location: { lat: 30.25, lng: 120.15 },
              ad_info: { province: '浙江省', city: '杭州市', adcode: 330100 },
              tel: '不应透传',
              category: '不应透传',
            },
          ],
        });
      },
    });
    const result = await provider.search({
      keyword: '西湖',
      city: '杭州',
      pageIndex: 1,
      pageSize: 1,
    });
    const url = new URL(requested);
    assert.equal(url.searchParams.get('key'), 'server-secret-key');
    assert.equal(url.searchParams.get('keyword'), '西湖');
    assert.deepEqual(result, {
      data: [
        {
          source: 'tencent',
          sourcePlaceId: 'place-1',
          name: '西湖',
          address: '杭州市西湖区',
          city: '杭州市',
          province: '浙江省',
          coordinateSystem: 'GCJ-02',
          latitude: 30.25,
          longitude: 120.15,
        },
      ],
      hasMore: true,
      nextPageIndex: 2,
    });
    assert.equal('key' in result.data[0], false);
    assert.equal('tel' in result.data[0], false);
    assert.equal('ad_info' in result.data[0], false);
  });

  it('空结果、可选字段缺失和单个 malformed 候选不会导致错误响应', async () => {
    const provider = createTencentPlaceSearch(config, {
      fetchImpl: async () =>
        jsonResponse({
          status: 0,
          count: 0,
          data: [
            { id: 'valid', title: '有效地点', location: { lat: 30, lng: 120 } },
            { id: 'missing-location', title: '无效地点' },
          ],
        }),
    });
    const result = await provider.search({ keyword: '无结果', pageIndex: 1, pageSize: 10 });
    assert.deepEqual(result.data, [
      {
        source: 'tencent',
        sourcePlaceId: 'valid',
        name: '有效地点',
        address: null,
        city: null,
        province: null,
        coordinateSystem: 'GCJ-02',
        latitude: 30,
        longitude: 120,
      },
    ]);
    assert.equal(result.hasMore, false);
    assert.equal(result.nextPageIndex, null);
  });

  it('限流、额度、网络、HTTP 和 malformed 响应均映射为稳定错误', async () => {
    const cases = [
      {
        response: jsonResponse({ status: 120, message: 'rate limit' }),
        code: 'RATE_LIMITED',
        status: 429,
      },
      {
        response: jsonResponse({ status: 114, message: 'quota exceeded' }),
        code: 'DEPENDENCY_UNAVAILABLE',
        status: 503,
      },
      {
        response: jsonResponse({ status: 0, data: 'wrong' }),
        code: 'DEPENDENCY_UNAVAILABLE',
        status: 503,
      },
      { response: jsonResponse({}, 500), code: 'DEPENDENCY_UNAVAILABLE', status: 503 },
      { response: jsonResponse({}, 429), code: 'RATE_LIMITED', status: 429 },
    ];
    for (const testCase of cases) {
      const provider = createTencentPlaceSearch(config, {
        fetchImpl: async () => testCase.response,
      });
      await assert.rejects(
        provider.search({ keyword: '西湖', pageIndex: 1, pageSize: 10 }),
        (error: unknown) => {
          assert.ok(error instanceof DomainError);
          assert.equal(error.code, testCase.code);
          assert.equal(error.statusCode, testCase.status);
          assert.equal(error.message.includes('server-secret-key'), false);
          return true;
        },
      );
    }
    const offline = createTencentPlaceSearch(config, {
      fetchImpl: async () => {
        throw new Error('offline');
      },
    });
    await assert.rejects(
      offline.search({ keyword: '西湖', pageIndex: 1, pageSize: 10 }),
      /无法连接地点搜索服务/,
    );
  });
});

describe('地点坐标规范化', () => {
  it('已知国内点 GCJ-02 转回 WGS84 的误差小于约一米', () => {
    const wgs = { latitude: 39.908823, longitude: 116.39747 };
    const gcj = wgs84ToGcj02(wgs);
    const restored = gcj02ToWgs84(gcj);
    assert.ok(Math.abs(restored.latitude - wgs.latitude) < 0.00001);
    assert.ok(Math.abs(restored.longitude - wgs.longitude) < 0.00001);
    assert.notDeepEqual(gcj, wgs);
  });

  it('境外手动点不偏移，WGS84 保持原值，非法边界被拒绝', () => {
    const overseas = { latitude: 48.85837, longitude: 2.294481 };
    assert.deepEqual(normalizeToWgs84(overseas, 'GCJ-02'), overseas);
    assert.deepEqual(normalizeToWgs84(overseas, 'WGS84'), overseas);
    assert.throws(() => normalizeToWgs84({ latitude: 91, longitude: 120 }, 'WGS84'), /经纬度/);
    assert.throws(() => normalizeToWgs84({ latitude: 30, longitude: 181 }, 'WGS84'), /经纬度/);
    assert.throws(
      () => normalizeToWgs84({ latitude: Number.NaN, longitude: 120 }, 'WGS84'),
      /经纬度/,
    );
  });
});
