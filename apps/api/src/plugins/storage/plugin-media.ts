import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { ValidationException } from '@/common/exceptions/app.exception';
import {
  DEFAULT_WALLPAPER_PLUGIN_ID,
  ensurePreinstalledWallpaperPlugin,
} from '@/plugins/preinstalled-wallpaper';
import { MAX_PLUGIN_ARCHIVE_BYTES } from '@/plugins/safe-archive.util';

export const PLUGIN_IMAGE_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.avif',
]);
export const PLUGIN_VIDEO_EXTS = new Set(['.mp4', '.webm', '.ogg']);

export function hasMatchingMediaMagic(
  fileName: string,
  buffer: unknown,
): boolean {
  if (typeof buffer !== 'object' || !Buffer.isBuffer(buffer)) return false;
  const ext = extname(fileName).toLowerCase();
  if (ext === '.png') {
    return (
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    );
  }
  if (ext === '.jpg' || ext === '.jpeg') {
    return (
      buffer.length >= 3 &&
      buffer[0] === 0xff &&
      buffer[1] === 0xd8 &&
      buffer[2] === 0xff
    );
  }
  if (ext === '.gif') {
    return (
      buffer.length >= 6 &&
      (buffer.subarray(0, 6).toString('ascii') === 'GIF87a' ||
        buffer.subarray(0, 6).toString('ascii') === 'GIF89a')
    );
  }
  if (ext === '.webp') {
    return (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  if (ext === '.webm') {
    return (
      buffer.length >= 4 &&
      buffer[0] === 0x1a &&
      buffer[1] === 0x45 &&
      buffer[2] === 0xdf &&
      buffer[3] === 0xa3
    );
  }
  if (ext === '.mp4' || ext === '.avif') {
    return (
      buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp'
    );
  }
  if (ext === '.ogg') {
    return (
      buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === 'OggS'
    );
  }
  if (ext === '.svg') {
    const head = buffer.subarray(0, 512).toString('utf8').toLowerCase();
    return head.includes('<svg') && !head.includes('<script');
  }
  return false;
}

export async function saveWallpaperMediaFile(
  pluginsDir: string,
  fileName: string,
  buffer: Buffer,
): Promise<{ assetPath: string; mediaType: 'image' | 'video' }> {
  if (typeof buffer !== 'object' || !Buffer.isBuffer(buffer)) {
    throw new ValidationException('Wallpaper media file must be a Buffer');
  }
  if (buffer.length === 0) {
    throw new ValidationException('Wallpaper media file is empty');
  }
  if (buffer.length > MAX_PLUGIN_ARCHIVE_BYTES) {
    throw new ValidationException(
      `Wallpaper media exceeds ${MAX_PLUGIN_ARCHIVE_BYTES} bytes`,
    );
  }
  const ext = extname(fileName.trim()).toLowerCase();
  const isImage = PLUGIN_IMAGE_EXTS.has(ext);
  const isVideo = PLUGIN_VIDEO_EXTS.has(ext);
  if (!isImage && !isVideo) {
    throw new ValidationException(
      `Unsupported wallpaper media extension "${ext}"`,
    );
  }
  if (!hasMatchingMediaMagic(fileName, buffer)) {
    throw new ValidationException(
      `File content does not match "${ext}" media format`,
    );
  }

  await ensurePreinstalledWallpaperPlugin(pluginsDir, []);

  const assetsDir = join(pluginsDir, DEFAULT_WALLPAPER_PLUGIN_ID, 'assets');
  await mkdir(assetsDir, { recursive: true });
  const safeFile = `custom-wallpaper${ext}`;
  const targetFile = join(assetsDir, safeFile);

  // Clean older custom-wallpaper.* files before saving the new one
  const existing = await readdir(assetsDir).catch(() => []);
  for (const oldFile of existing) {
    if (oldFile.startsWith('custom-wallpaper')) {
      await rm(join(assetsDir, oldFile), { force: true });
    }
  }
  await writeFile(targetFile, buffer);

  return {
    assetPath: `assets/${safeFile}`,
    mediaType: isVideo ? 'video' : 'image',
  };
}

export async function readSafePluginAssetBytes(
  filePath: string,
): Promise<Buffer> {
  return readFile(filePath);
}
