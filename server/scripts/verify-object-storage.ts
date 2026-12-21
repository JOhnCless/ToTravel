import 'dotenv/config';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetBucketLifecycleConfigurationCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutBucketLifecycleConfigurationCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const expectedPrefix = 'probes/';
const contentType = 'image/png';

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} 未配置，无法执行真实对象存储验证`);
  }
  return value;
}

function assertLocalEndpoint(endpoint: string): void {
  const url = new URL(endpoint);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error('该验证会创建桶并修改生命周期，仅允许本机回环地址');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('OBJECT_STORAGE_ENDPOINT 必须使用 HTTP 或 HTTPS');
  }
}

function errorStatus(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('$metadata' in error)) {
    return undefined;
  }
  const metadata = error.$metadata;
  if (typeof metadata !== 'object' || metadata === null || !('httpStatusCode' in metadata)) {
    return undefined;
  }
  return typeof metadata.httpStatusCode === 'number' ? metadata.httpStatusCode : undefined;
}

function isMissingBucketError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    ['NoSuchBucket', 'NotFound'].includes(String(error.name))
  );
}

async function main() {
  const endpoint = requiredEnv('OBJECT_STORAGE_ENDPOINT');
  const bucket = requiredEnv('OBJECT_STORAGE_BUCKET');
  const accessKeyId = requiredEnv('OBJECT_STORAGE_ACCESS_KEY_ID');
  const secretAccessKey = requiredEnv('OBJECT_STORAGE_ACCESS_KEY_SECRET');
  assertLocalEndpoint(endpoint);

  const client = new S3Client({
    endpoint,
    region: process.env.OBJECT_STORAGE_REGION || 'us-east-1',
    credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    forcePathStyle: true,
  });
  const key = `${expectedPrefix}${randomUUID()}.png`;
  let objectCreated = false;

  try {
    try {
      await client.send(new CreateBucketCommand({ Bucket: bucket }));
      console.log(`私有测试桶创建成功: ${bucket}`);
    } catch (error) {
      if (isMissingBucketError(error)) {
        throw error;
      }
      if (errorStatus(error) !== 409) {
        throw error;
      }
      console.log(`复用已有测试桶: ${bucket}`);
    }

    const fixtureUrl = new URL('../../miniprogram/assets/map-marker-checkin.png', import.meta.url);
    const fixture = await readFile(fileURLToPath(fixtureUrl));
    const expectedHash = createHash('sha256').update(fixture).digest('hex');
    objectCreated = true;
    let uploaded = false;
    let uploadAttempts = 0;
    let lastUploadError: unknown;
    for (let attempt = 1; attempt <= 3; attempt++) {
      uploadAttempts = attempt;
      const uploadUrl = await getSignedUrl(
        client,
        new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: contentType }),
        { expiresIn: 60 },
      );
      let uploadResponse: Response | undefined;
      try {
        uploadResponse = await fetch(uploadUrl, {
          method: 'PUT',
          headers: { 'Content-Type': contentType },
          body: new Uint8Array(fixture),
          signal: AbortSignal.timeout(10_000),
        });
      } catch (error) {
        lastUploadError = error;
      }

      if (uploadResponse?.ok) {
        uploaded = true;
        break;
      }
      if (uploadResponse) {
        const responseBody = await uploadResponse.text();
        lastUploadError = new Error(
          `预签名上传失败: HTTP ${uploadResponse.status} ${responseBody.slice(0, 500)}`,
        );
        if (uploadResponse.status !== 429 && uploadResponse.status < 500) {
          throw lastUploadError;
        }
      }
      if (attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
      }
    }
    if (!uploaded) {
      throw lastUploadError instanceof Error
        ? lastUploadError
        : new Error('预签名上传在三次尝试后仍失败');
    }

    const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    if (head.ContentLength !== fixture.byteLength || head.ContentType !== contentType) {
      throw new Error('HEAD 返回的文件大小或 Content-Type 不一致');
    }

    const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (!object.Body) {
      throw new Error('GET 未返回文件内容');
    }
    const downloaded = await object.Body.transformToByteArray();
    const actualHash = createHash('sha256').update(downloaded).digest('hex');
    if (actualHash !== expectedHash) {
      throw new Error('GET 文件 SHA256 与上传前不一致');
    }

    const objectUrl = `${endpoint.replace(/\/$/, '')}/${bucket}/${key
      .split('/')
      .map(encodeURIComponent)
      .join('/')}`;
    const anonymousResponse = await fetch(objectUrl, {
      signal: AbortSignal.timeout(10_000),
    });
    if (anonymousResponse.ok) {
      throw new Error(`未签名读取应被拒绝，实际为 HTTP ${anonymousResponse.status}`);
    }
    if (![401, 403].includes(anonymousResponse.status)) {
      throw new Error(`未签名读取返回异常状态: HTTP ${anonymousResponse.status}`);
    }

    await client.send(
      new PutBucketLifecycleConfigurationCommand({
        Bucket: bucket,
        LifecycleConfiguration: {
          Rules: [
            {
              ID: 'delete-local-probes-after-one-day',
              Status: 'Enabled',
              Filter: { Prefix: expectedPrefix },
              Expiration: { Days: 1 },
            },
          ],
        },
      }),
    );
    const lifecycle = await client.send(
      new GetBucketLifecycleConfigurationCommand({ Bucket: bucket }),
    );
    const probeRule = lifecycle.Rules?.find(
      (rule) =>
        rule.ID === 'delete-local-probes-after-one-day' &&
        rule.Status === 'Enabled' &&
        rule.Filter?.Prefix === expectedPrefix &&
        rule.Expiration?.Days === 1,
    );
    if (!probeRule) {
      throw new Error('probes/ 前缀的一天生命周期配置读回不一致');
    }

    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
    objectCreated = false;
    try {
      await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
      throw new Error('DELETE 后 HEAD 仍能找到测试对象');
    } catch (error) {
      if (errorStatus(error) !== 404) {
        throw error;
      }
    }

    console.log(
      JSON.stringify(
        {
          endpoint,
          bucket,
          checks: {
            presignedUpload: true,
            headMetadata: true,
            getSha256: true,
            anonymousReadDenied: true,
            probeLifecycleDays: 1,
            deleteAndHeadNotFound: true,
          },
          byteLength: fixture.byteLength,
          uploadAttempts,
          sha256: expectedHash,
        },
        null,
        2,
      ),
    );
    console.log('本机 S3 上传、读取、权限、生命周期和删除验证全部通过');
  } finally {
    if (objectCreated) {
      await client
        .send(new DeleteObjectCommand({ Bucket: bucket, Key: key }))
        .catch(() => undefined);
    }
    client.destroy();
  }
}

main().catch((error: unknown) => {
  console.error('对象存储验证失败:', error instanceof Error ? error.message : error);
  process.exit(1);
});
