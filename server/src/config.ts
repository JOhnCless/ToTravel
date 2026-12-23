import 'dotenv/config';

import { z } from 'zod';

const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(0).max(65535).default(7101),
  WECHAT_APP_ID: z.string().trim().min(1).optional(),
  WECHAT_APP_SECRET: z.string().trim().min(1).optional(),
  WECHAT_API_BASE_URL: z.string().url().default('https://api.weixin.qq.com'),
  WECHAT_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(5_000),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(300).default(7_200),
  REFRESH_TOKEN_TTL_SECONDS: z.coerce.number().int().min(3_600).default(2_592_000),
  TENCENT_LOCATION_KEY: z.string().trim().min(1).optional(),
  TENCENT_LOCATION_API_BASE_URL: z.string().url().default('https://apis.map.qq.com'),
  TENCENT_LOCATION_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(5_000),
  OBJECT_STORAGE_ENDPOINT: z.string().url().optional(),
  OBJECT_STORAGE_BUCKET: z.string().trim().min(1).optional(),
  OBJECT_STORAGE_ACCESS_KEY_ID: z.string().trim().min(1).optional(),
  OBJECT_STORAGE_ACCESS_KEY_SECRET: z.string().trim().min(1).optional(),
  OBJECT_STORAGE_REGION: z.string().trim().min(1).default('us-east-1'),
  OBJECT_STORAGE_PRESIGN_TTL_SECONDS: z.coerce.number().int().min(60).max(900).default(300),
  OBJECT_STORAGE_MAX_PHOTO_BYTES: z.coerce
    .number()
    .int()
    .min(1024)
    .max(20 * 1024 * 1024)
    .default(10 * 1024 * 1024),
  CLEANUP_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  CLEANUP_BATCH_SIZE: z.coerce.number().int().min(1).max(500).default(50),
  CLEANUP_MAX_BATCHES_PER_RUN: z.coerce.number().int().min(1).max(100).default(10),
  CLEANUP_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(1_000)
    .default(60 * 60 * 1_000),
  CLEANUP_RETRY_BASE_SECONDS: z.coerce.number().int().min(1).default(60),
  CLEANUP_RETRY_MAX_SECONDS: z.coerce
    .number()
    .int()
    .min(1)
    .default(60 * 60),
});

export type AppConfig = z.infer<typeof configSchema>;

export function loadConfig(environment: NodeJS.ProcessEnv = process.env): AppConfig {
  return configSchema.parse(environment);
}
