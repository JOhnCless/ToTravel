export const MAX_PHOTOS = 9;
export const MAX_PHOTO_EDGE = 2560;
export const TARGET_PHOTO_BYTES = 2 * 1024 * 1024;
export const DEFAULT_JPEG_QUALITY = 80;

export interface ImageDimensions {
  width: number;
  height: number;
}

export interface CompressedPhoto extends ImageDimensions {
  path: string;
  sizeBytes: number;
  quality: number;
  mimeType: 'image/jpeg';
}

export interface PhotoCompressionDependencies {
  dimensions(path: string): Promise<ImageDimensions>;
  compress(path: string, quality: number, target: ImageDimensions): Promise<string>;
  size(path: string): Promise<number>;
}

export function targetDimensions(
  image: ImageDimensions,
  maximumEdge = MAX_PHOTO_EDGE,
): ImageDimensions {
  if (
    !Number.isFinite(image.width) ||
    !Number.isFinite(image.height) ||
    image.width < 1 ||
    image.height < 1
  ) {
    throw new Error('无法读取图片尺寸');
  }
  const scale = Math.min(1, maximumEdge / Math.max(image.width, image.height));
  return {
    width: Math.max(1, Math.round(image.width * scale)),
    height: Math.max(1, Math.round(image.height * scale)),
  };
}

export async function compressPhoto(
  path: string,
  dependencies: PhotoCompressionDependencies,
): Promise<CompressedPhoto> {
  const original = await dependencies.dimensions(path);
  const target = targetDimensions(original);
  let best: { path: string; sizeBytes: number; quality: number } | null = null;
  for (const quality of [DEFAULT_JPEG_QUALITY, 70, 60, 50]) {
    const compressedPath = await dependencies.compress(path, quality, target);
    const sizeBytes = await dependencies.size(compressedPath);
    if (sizeBytes < 1) throw new Error('图片压缩结果为空');
    if (!best || sizeBytes < best.sizeBytes) best = { path: compressedPath, sizeBytes, quality };
    if (sizeBytes <= TARGET_PHOTO_BYTES) {
      best = { path: compressedPath, sizeBytes, quality };
      break;
    }
  }
  return {
    path: best!.path,
    sizeBytes: best!.sizeBytes,
    quality: best!.quality,
    mimeType: 'image/jpeg',
    ...target,
  };
}

export function wxPhotoCompressionDependencies(): PhotoCompressionDependencies {
  const files = wx.getFileSystemManager();
  return {
    dimensions: (path) =>
      new Promise((resolve, reject) => {
        wx.getImageInfo({
          src: path,
          success: (result) => resolve({ width: result.width, height: result.height }),
          fail: () => reject(new Error('无法读取图片，可能是不支持的格式')),
        });
      }),
    compress: (path, quality, target) =>
      new Promise((resolve, reject) => {
        wx.compressImage({
          src: path,
          quality,
          compressedWidth: target.width,
          compressedHeight: target.height,
          success: (result) => resolve(result.tempFilePath),
          fail: () => reject(new Error('图片压缩失败，可稍后重试')),
        });
      }),
    size: (path) =>
      new Promise((resolve, reject) => {
        files.stat({
          path,
          success: (result) => {
            const stats = Array.isArray(result.stats) ? result.stats[0] : result.stats;
            resolve(Number(stats.size));
          },
          fail: () => reject(new Error('无法读取压缩图片大小')),
        });
      }),
  };
}

export function readPhotoBinary(path: string): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    wx.getFileSystemManager().readFile({
      filePath: path,
      success: (result) => {
        if (result.data instanceof ArrayBuffer) resolve(result.data);
        else reject(new Error('图片读取结果无效'));
      },
      fail: () => reject(new Error('图片文件不可用，请重新选择')),
    });
  });
}
