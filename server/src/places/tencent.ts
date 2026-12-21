import { z } from 'zod';

import { DomainError } from '../errors.js';
import type { PlaceCandidate, PlaceSearchProvider } from './types.js';

export interface TencentLocationConfig {
  TENCENT_LOCATION_KEY?: string;
  TENCENT_LOCATION_API_BASE_URL: string;
  TENCENT_LOCATION_TIMEOUT_MS: number;
}

const responseSchema = z.object({
  status: z.number().int(),
  message: z.string().optional(),
  count: z.number().int().nonnegative().optional(),
  data: z.array(z.record(z.unknown())).optional(),
});
const candidateSchema = z.object({
  id: z.string().min(1).max(200),
  title: z.string().trim().min(1).max(200),
  address: z.string().max(500).optional(),
  location: z.object({ lat: z.number().finite(), lng: z.number().finite() }),
  ad_info: z
    .object({
      province: z.string().max(100).optional(),
      city: z.string().max(100).optional(),
    })
    .optional(),
});

function providerError(status: number, message = ''): DomainError {
  if (status === 120 || status === 121 || status === 450 || /频率|限流|rate/i.test(message)) {
    return new DomainError('RATE_LIMITED', '地点搜索过于频繁，请稍后重试', 429);
  }
  if (status === 114 || /配额|额度|quota/i.test(message)) {
    return new DomainError('DEPENDENCY_UNAVAILABLE', '地点搜索额度暂不可用', 503);
  }
  return new DomainError('DEPENDENCY_UNAVAILABLE', '地点搜索服务暂时不可用', 503);
}

export function createTencentPlaceSearch(
  config: TencentLocationConfig,
  dependencies: { fetchImpl?: typeof fetch } = {},
): PlaceSearchProvider {
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  return {
    async search({ keyword, city, pageIndex, pageSize }) {
      if (!config.TENCENT_LOCATION_KEY) {
        throw new DomainError('DEPENDENCY_UNAVAILABLE', '地点搜索服务尚未配置', 503);
      }
      const url = new URL(
        `${config.TENCENT_LOCATION_API_BASE_URL.replace(/\/$/, '')}/ws/place/v1/search`,
      );
      url.searchParams.set('keyword', keyword);
      url.searchParams.set('boundary', `region(${city || '全国'},0)`);
      url.searchParams.set('page_size', String(pageSize));
      url.searchParams.set('page_index', String(pageIndex));
      url.searchParams.set('key', config.TENCENT_LOCATION_KEY);
      let response: Response;
      try {
        response = await fetchImpl(url, {
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(config.TENCENT_LOCATION_TIMEOUT_MS),
        });
      } catch {
        throw new DomainError('DEPENDENCY_UNAVAILABLE', '无法连接地点搜索服务', 503);
      }
      if (response.status === 429)
        throw new DomainError('RATE_LIMITED', '地点搜索过于频繁，请稍后重试', 429);
      if (!response.ok)
        throw new DomainError('DEPENDENCY_UNAVAILABLE', '地点搜索服务返回异常', 503);
      let body: z.infer<typeof responseSchema>;
      try {
        body = responseSchema.parse(await response.json());
      } catch {
        throw new DomainError('DEPENDENCY_UNAVAILABLE', '地点搜索返回了无法识别的数据', 503);
      }
      if (body.status !== 0) throw providerError(body.status, body.message);
      const data: PlaceCandidate[] = [];
      for (const item of body.data ?? []) {
        const parsed = candidateSchema.safeParse(item);
        if (!parsed.success) continue;
        const candidate = parsed.data;
        if (Math.abs(candidate.location.lat) > 90 || Math.abs(candidate.location.lng) > 180)
          continue;
        data.push({
          source: 'tencent',
          sourcePlaceId: candidate.id,
          name: candidate.title,
          address: candidate.address?.trim() || null,
          city: candidate.ad_info?.city?.trim() || null,
          province: candidate.ad_info?.province?.trim() || null,
          coordinateSystem: 'GCJ-02',
          latitude: candidate.location.lat,
          longitude: candidate.location.lng,
        });
      }
      const consumed = pageIndex * pageSize;
      const hasMore =
        typeof body.count === 'number' ? body.count > consumed : data.length === pageSize;
      return { data, hasMore, nextPageIndex: hasMore ? pageIndex + 1 : null };
    },
  };
}
