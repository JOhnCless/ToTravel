import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { compressPhoto, targetDimensions } from './photo-pipeline';

describe('打卡图片压缩管线', () => {
  it('长边限制为 2560，保持宽高比且小图不放大', () => {
    assert.deepEqual(targetDimensions({ width: 5120, height: 2560 }), {
      width: 2560,
      height: 1280,
    });
    assert.deepEqual(targetDimensions({ width: 1080, height: 1920 }), {
      width: 1080,
      height: 1920,
    });
    assert.deepEqual(targetDimensions({ width: 1000, height: 3000 }), { width: 853, height: 2560 });
    assert.throws(() => targetDimensions({ width: 0, height: 100 }), /尺寸/);
  });

  it('默认 JPEG 质量 80，达标即停止并输出实际尺寸体积', async () => {
    const calls: { quality: number; target: unknown }[] = [];
    const result = await compressPhoto('original.jpg', {
      dimensions: async () => ({ width: 4000, height: 2000 }),
      compress: async (_path, quality, target) => {
        calls.push({ quality, target });
        return `compressed-${quality}.jpg`;
      },
      size: async () => 1024 * 1024,
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].quality, 80);
    assert.deepEqual(calls[0].target, { width: 2560, height: 1280 });
    assert.equal(result.path, 'compressed-80.jpg');
    assert.equal(result.mimeType, 'image/jpeg');
    assert.equal(result.sizeBytes, 1024 * 1024);
  });

  it('体积超过 2 MiB 时逐级降质，仍超限则保留最小结果且可识别', async () => {
    const qualities: number[] = [];
    const result = await compressPhoto('large.jpg', {
      dimensions: async () => ({ width: 3000, height: 3000 }),
      compress: async (_path, quality) => {
        qualities.push(quality);
        return `q-${quality}`;
      },
      size: async (path) =>
        ({
          'q-80': 4 * 1024 * 1024,
          'q-70': 3 * 1024 * 1024,
          'q-60': 2600 * 1024,
          'q-50': 2200 * 1024,
        })[path]!,
    });
    assert.deepEqual(qualities, [80, 70, 60, 50]);
    assert.equal(result.quality, 50);
    assert.equal(result.sizeBytes, 2200 * 1024);
    assert.ok(result.sizeBytes > 2 * 1024 * 1024);
  });

  it('拒绝损坏尺寸或空压缩结果', async () => {
    await assert.rejects(
      compressPhoto('broken.heic', {
        dimensions: async () => ({ width: 0, height: 100 }),
        compress: async () => 'unused',
        size: async () => 1,
      }),
      /尺寸/,
    );
    await assert.rejects(
      compressPhoto('empty.jpg', {
        dimensions: async () => ({ width: 100, height: 100 }),
        compress: async () => 'empty-output',
        size: async () => 0,
      }),
      /为空/,
    );
  });
});
