import 'dotenv/config';

interface TencentPlace {
  id?: string;
  title?: string;
  address?: string;
  location?: { lat: number; lng: number };
  ad_info?: { province?: string; city?: string; adcode?: number };
}

interface TencentSearchResponse {
  status: number;
  message: string;
  data?: TencentPlace[];
}

const probes = [
  { keyword: '西湖', city: '杭州' },
  { keyword: '灵隐寺', city: '杭州' },
  { keyword: '知味观', city: '杭州' },
] as const;

async function search(keyword: string, city: string, key: string) {
  const url = new URL('https://apis.map.qq.com/ws/place/v1/search');
  url.searchParams.set('keyword', keyword);
  url.searchParams.set('boundary', `region(${city},0)`);
  url.searchParams.set('page_size', '5');
  url.searchParams.set('page_index', '1');
  url.searchParams.set('key', key);

  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) {
    throw new Error(`腾讯地点搜索 HTTP ${response.status}`);
  }

  const body = (await response.json()) as TencentSearchResponse;
  if (body.status !== 0) {
    throw new Error(`腾讯地点搜索失败 ${body.status}: ${body.message}`);
  }
  if (!body.data?.length) {
    throw new Error(`${city}／${keyword} 没有返回候选地点`);
  }

  const first = body.data[0];
  if (
    !first.id ||
    !first.title ||
    !first.location ||
    !Number.isFinite(first.location.lat) ||
    !Number.isFinite(first.location.lng) ||
    !first.ad_info?.city
  ) {
    throw new Error(`${city}／${keyword} 缺少 ID、坐标或城市字段`);
  }

  console.log(
    JSON.stringify({
      keyword,
      requestedCity: city,
      resultCount: body.data.length,
      firstResult: {
        id: first.id,
        title: first.title,
        address: first.address ?? null,
        city: first.ad_info.city,
        province: first.ad_info.province ?? null,
        adcode: first.ad_info.adcode ?? null,
        location: first.location,
        coordinateSystem: 'GCJ-02（腾讯位置服务约定）',
      },
    }),
  );
}

async function main() {
  const key = process.env.TENCENT_LOCATION_KEY;
  if (!key) {
    throw new Error('TENCENT_LOCATION_KEY 未配置，无法执行真实地点搜索验证');
  }

  for (const probe of probes) {
    await search(probe.keyword, probe.city, key);
  }

  console.log('地点搜索、坐标和城市字段验证通过');
  console.log('额度与费用不能由搜索 API 证明，仍需核对腾讯位置服务控制台');
}

main().catch((error: unknown) => {
  console.error('腾讯位置服务验证失败:', error instanceof Error ? error.message : error);
  process.exit(1);
});
