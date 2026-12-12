import type { Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Dirent } from 'node:fs';
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import {
  ConflictException,
  ValidationException,
} from '@/common/exceptions/app.exception';
import {
  isSameOrInside,
  toComparable,
  type PathPlatform,
} from '@/common/utils/path.util';
import {
  isDataDirWriteError,
  wrapDataDirWriteError,
} from '@/core/app-paths/app-paths.util';
import {
  PLUGIN_MANIFEST_FILENAMES,
  type IPluginManifest,
  type PluginManifestFormat,
} from '@/core/plugins/plugin-catalog.types';
import type {
  IPluginRisk,
  IPluginRiskReason,
} from '@/plugins/interfaces/plugins.types';
import {
  normalizeStandardPluginManifest,
  slugifyPluginId,
} from '@/plugins/plugin-manifest.validator';
import {
  DEFAULT_WALLPAPER_PLUGIN_ID,
  WALLPAPER_INSTALL_MARKER_FILE,
} from '@/plugins/preinstalled-wallpaper';
import {
  extractTarGzBuffer,
  extractZipBuffer,
  MAX_PLUGIN_UNCOMPRESSED_BYTES,
  type IExtractedArchiveFile,
} from '@/plugins/safe-archive.util';
import {
  hasMatchingMediaMagic,
  PLUGIN_IMAGE_EXTS,
  PLUGIN_VIDEO_EXTS,
} from '@/plugins/storage/plugin-media';

export interface IStagedInstallPreview {
  kind: 'install';
  previewId: string;
  sourceKind: 'file' | 'url';
  sourceLabel: string;
  sourceUrl: string | null;
  manifest: IPluginManifest;
  format: PluginManifestFormat;
  stagedDir: string;
  fileRelativePaths: string[];
  totalBytes: number;
  willOverwrite: boolean;
  risk: IPluginRisk;
  expiresAtMs: number;
}

export interface IStagedUninstallPreview {
  kind: 'uninstall';
  previewId: string;
  pluginId: string;
  pluginName: string;
  preinstalled: boolean;
  targetDir: string;
  risk: IPluginRisk;
  expiresAtMs: number;
}

export type IStoredPluginPreview =
  IStagedInstallPreview | IStagedUninstallPreview;

export function resolveContainedPluginPath(
  baseDir: string,
  relativePath: string,
  platform: PathPlatform,
): string {
  const segments = relativePath.split('/').filter(Boolean);
  if (
    segments.length === 0 ||
    segments.some(
      (seg) =>
        seg === '.' || seg === '..' || seg.includes('\\') || seg.includes(':'),
    )
  ) {
    throw new ValidationException(
      `Invalid plugin relative path "${relativePath}"`,
    );
  }
  const candidate = resolve(baseDir, ...segments);
  const baseComparable = toComparable(baseDir, platform);
  const candidateComparable = toComparable(candidate, platform);
  if (
    candidateComparable === baseComparable ||
    !isSameOrInside(candidateComparable, baseComparable, platform)
  ) {
    throw new ValidationException(
      `Plugin path "${relativePath}" escapes target directory`,
    );
  }
  return candidate;
}

export async function sweepStalePreviewDirs(
  cacheDir: string | undefined,
  logger: Logger,
): Promise<void> {
  if (!cacheDir) return;
  const previewCacheRoot = join(cacheDir, 'plugin-previews');
  let entries: Dirent[];
  try {
    entries = await readdir(previewCacheRoot, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn(
        `Failed to scan plugin preview cache directory ${previewCacheRoot}`,
        error,
      );
    }
    return;
  }
  await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map((entry) =>
        rm(join(previewCacheRoot, entry.name), {
          recursive: true,
          force: true,
        }).catch(() => undefined),
      ),
  );
}

export function extractAndValidatePluginPackage(
  fileName: string,
  buffer: Buffer,
  sourceKind: 'file' | 'url',
  sourceLabel: string,
  discoveredIds: ReadonlySet<string>,
): {
  files: IExtractedArchiveFile[];
  totalBytes: number;
  chosenFormat: PluginManifestFormat;
  manifest: IPluginManifest;
  willOverwrite: boolean;
  risk: IPluginRisk;
} {
  const lower = fileName.toLowerCase();
  let files: IExtractedArchiveFile[];

  try {
    if (lower.endsWith('.zip')) {
      files = extractZipBuffer(buffer);
    } else if (lower.endsWith('.tgz') || lower.endsWith('.tar.gz')) {
      files = extractTarGzBuffer(buffer);
    } else if (lower.endsWith('.json')) {
      const format: PluginManifestFormat = PLUGIN_MANIFEST_FILENAMES.includes(
        lower as PluginManifestFormat,
      )
        ? (lower as PluginManifestFormat)
        : 'manifest.json';
      files = [{ relativePath: format, content: buffer }];
    } else if (lower.endsWith('.html') || lower.endsWith('.htm')) {
      const title = basename(fileName, extname(fileName)) || 'Web Wallpaper';
      const autoProject = {
        title,
        type: 'web',
        file: 'index.html',
        description: 'Single-file HTML live wallpaper installed via PkgSteward',
      };
      files = [
        {
          relativePath: 'project.json',
          content: Buffer.from(`${JSON.stringify(autoProject, null, 2)}\n`),
        },
        { relativePath: 'index.html', content: buffer },
      ];
    } else if (
      PLUGIN_IMAGE_EXTS.has(extname(lower)) ||
      PLUGIN_VIDEO_EXTS.has(extname(lower))
    ) {
      const ext = extname(lower);
      if (!hasMatchingMediaMagic(fileName, buffer)) {
        throw new ValidationException(
          `File content does not match "${ext}" media signature`,
        );
      }
      const mediaType = PLUGIN_VIDEO_EXTS.has(ext) ? 'video' : 'image';
      const title = basename(fileName, ext) || 'Media Wallpaper';
      const autoProject = {
        title,
        type: mediaType,
        file: `media${ext}`,
        description: `Custom ${mediaType} wallpaper installed via PkgSteward`,
      };
      files = [
        {
          relativePath: 'project.json',
          content: Buffer.from(`${JSON.stringify(autoProject, null, 2)}\n`),
        },
        { relativePath: `media${ext}`, content: buffer },
      ];
    } else {
      throw new ValidationException(
        `Unsupported plugin package file "${fileName}". Use .zip, .tgz, .json, .html, image, or video.`,
      );
    }
  } catch (error) {
    if (error instanceof ValidationException) throw error;
    throw new ValidationException((error as Error).message);
  }

  const totalBytes = files.reduce((acc, { content }) => {
    if (typeof content !== 'object' || !Buffer.isBuffer(content)) {
      throw new ValidationException('Plugin entry content must be a Buffer');
    }
    return acc + content.length;
  }, 0);
  if (totalBytes > MAX_PLUGIN_UNCOMPRESSED_BYTES) {
    throw new ValidationException(
      `Extracted plugin exceeds ${MAX_PLUGIN_UNCOMPRESSED_BYTES} bytes`,
    );
  }

  let chosenFormat: PluginManifestFormat | null = null;
  let chosenFile: IExtractedArchiveFile | undefined;
  for (const fmt of PLUGIN_MANIFEST_FILENAMES) {
    const hit = files.find((f) => f.relativePath.toLowerCase() === fmt);
    if (hit) {
      chosenFormat = fmt;
      chosenFile = hit;
      break;
    }
  }
  if (!chosenFormat || !chosenFile) {
    throw new ValidationException(
      `Plugin package must include one of: ${PLUGIN_MANIFEST_FILENAMES.join(', ')}`,
    );
  }

  let manifest: IPluginManifest;
  try {
    const parsedJson = JSON.parse(
      chosenFile.content.toString('utf8').replace(/^\uFEFF/, ''),
    ) as unknown;
    const parsedRecord =
      typeof parsedJson === 'object' && parsedJson !== null
        ? (parsedJson as Record<string, unknown>)
        : null;
    const explicitManifestTitle =
      parsedRecord &&
      typeof parsedRecord.title === 'string' &&
      parsedRecord.title.trim()
        ? parsedRecord.title
        : parsedRecord &&
            typeof parsedRecord.name === 'string' &&
            parsedRecord.name.trim()
          ? parsedRecord.name
          : undefined;
    const fallbackId = slugifyPluginId(
      explicitManifestTitle ??
        (basename(fileName, extname(fileName)) || 'custom-plugin'),
    );
    manifest = normalizeStandardPluginManifest(
      chosenFormat,
      parsedJson,
      fallbackId,
    );
  } catch (error) {
    throw new ValidationException(
      `Invalid ${chosenFormat}: ${(error as Error).message}`,
    );
  }

  const entry = manifest.entry ?? { kind: 'none', file: null };
  if (entry.file) {
    const hasEntryFile = files.some(
      (f) => f.relativePath.toLowerCase() === entry.file!.toLowerCase(),
    );
    if (!hasEntryFile) {
      throw new ValidationException(
        `Manifest references missing entry file "${entry.file}"`,
      );
    }
  }

  const willOverwrite = discoveredIds.has(manifest.id);
  const reasons: IPluginRiskReason[] = [];
  if (sourceKind === 'url') {
    reasons.push({
      code: 'PLUGIN_INSTALL_REMOTE',
      level: 'high',
      message: `Downloads and extracts external plugin content from "${sourceLabel}".`,
    });
  }
  if (entry.kind === 'web-sandbox') {
    reasons.push({
      code: 'PLUGIN_SANDBOX_SCRIPT',
      level: 'high',
      message:
        'Plugin contains interactive HTML/JS wallpaper code executed inside an isolated null-origin iframe sandbox (connect-src none).',
    });
  }
  if (willOverwrite) {
    reasons.push({
      code: 'PLUGIN_OVERWRITE',
      level: 'medium',
      message: `Replaces existing plugin folder "${manifest.id}".`,
    });
  }

  const level = reasons.some((r) => r.level === 'high')
    ? 'high'
    : reasons.some((r) => r.level === 'medium')
      ? 'medium'
      : 'low';

  return {
    files,
    totalBytes,
    chosenFormat,
    manifest,
    willOverwrite,
    risk: { level, reasons },
  };
}

export async function writeStagedPreviewFiles(
  stagedDir: string,
  files: readonly IExtractedArchiveFile[],
  platform: PathPlatform,
  dataDirHint?: string,
): Promise<void> {
  try {
    await mkdir(stagedDir, { recursive: true });
    for (const file of files) {
      const dest = resolveContainedPluginPath(
        stagedDir,
        file.relativePath,
        platform,
      );
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, file.content);
    }
  } catch (error) {
    await rm(stagedDir, { recursive: true, force: true }).catch(
      () => undefined,
    );
    if (isDataDirWriteError(error)) {
      throw wrapDataDirWriteError(dataDirHint ?? stagedDir, stagedDir, error);
    }
    throw error;
  }
}

export async function commitStagedPluginInstall(options: {
  pluginsDir: string;
  preview: IStagedInstallPreview;
  platform: PathPlatform;
  dataDirHint?: string;
  logger: Logger;
  onAfterInstall: (
    manifest: IPluginManifest,
    wasPreinstalledRemoved: boolean,
  ) => Promise<void>;
}): Promise<void> {
  const { pluginsDir, preview, platform, dataDirHint, logger, onAfterInstall } =
    options;
  const targetDir = join(pluginsDir, preview.manifest.id);
  const stagingDir = join(pluginsDir, `.staging-${randomUUID()}`);
  const backupDir = join(pluginsDir, `.backup-${randomUUID()}`);
  let hasBackup = false;
  let movedToTarget = false;

  try {
    let stagedDirReal: string;
    try {
      const stagedDirStat = await lstat(preview.stagedDir);
      if (stagedDirStat.isSymbolicLink() || !stagedDirStat.isDirectory()) {
        throw new ValidationException(
          'Plugin preview staging directory must be a non-symlink directory',
        );
      }
      stagedDirReal = await realpath(preview.stagedDir);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        throw new ConflictException(
          'Plugin preview staging directory is missing; generate a new preview',
        );
      }
      throw error;
    }
    const stagedDirRealComparable = toComparable(stagedDirReal, platform);

    await mkdir(stagingDir, { recursive: true });
    for (const relativePath of preview.fileRelativePaths) {
      const src = resolveContainedPluginPath(
        preview.stagedDir,
        relativePath,
        platform,
      );
      const dest = resolveContainedPluginPath(
        stagingDir,
        relativePath,
        platform,
      );
      let srcReal: string;
      try {
        const srcStat = await lstat(src);
        if (srcStat.isSymbolicLink() || !srcStat.isFile()) {
          throw new ValidationException(
            `Staged plugin file "${relativePath}" must be a regular non-symlink file`,
          );
        }
        srcReal = await realpath(src);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ENOTDIR') {
          throw new ConflictException(
            'Staged plugin preview file is missing; generate a new preview',
          );
        }
        throw error;
      }
      const srcRealComparable = toComparable(srcReal, platform);
      if (
        srcRealComparable === stagedDirRealComparable ||
        !isSameOrInside(srcRealComparable, stagedDirRealComparable, platform)
      ) {
        throw new ValidationException(
          `Staged plugin file "${relativePath}" resolves outside preview directory`,
        );
      }
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(srcReal, dest);
    }

    await writeFile(
      join(stagingDir, WALLPAPER_INSTALL_MARKER_FILE),
      `${JSON.stringify(
        {
          preinstalled: preview.manifest.id === DEFAULT_WALLPAPER_PLUGIN_ID,
          sourceKind: preview.sourceKind,
          sourceUrl: preview.sourceUrl,
          installedAt: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
      'utf8',
    );

    try {
      const existingStat = await lstat(targetDir);
      if (existingStat.isSymbolicLink() || !existingStat.isDirectory()) {
        throw new ValidationException(
          'Existing plugin target must be a non-symlink directory',
        );
      }
      await rename(targetDir, backupDir);
      hasBackup = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        if (isDataDirWriteError(error)) {
          throw wrapDataDirWriteError(
            dataDirHint ?? pluginsDir,
            pluginsDir,
            error,
          );
        }
        throw error;
      }
    }

    await rename(stagingDir, targetDir);
    movedToTarget = true;

    await onAfterInstall(
      preview.manifest,
      preview.manifest.id === DEFAULT_WALLPAPER_PLUGIN_ID,
    );

    if (hasBackup) {
      await rm(backupDir, { recursive: true, force: true }).catch((e) =>
        logger.warn(`Failed to remove backup plugin directory ${backupDir}`, e),
      );
    }
  } catch (error) {
    if (movedToTarget) {
      await rm(targetDir, { recursive: true, force: true }).catch(
        () => undefined,
      );
    }
    if (hasBackup) {
      await rename(backupDir, targetDir).catch(() => undefined);
    }
    await rm(stagingDir, { recursive: true, force: true }).catch(
      () => undefined,
    );
    if (isDataDirWriteError(error)) {
      throw wrapDataDirWriteError(dataDirHint ?? pluginsDir, pluginsDir, error);
    }
    throw error;
  }
}

export async function removePluginDirectorySafely(
  pluginsDir: string,
  targetDir: string,
  platform: PathPlatform,
): Promise<void> {
  const pluginsReal = await realpath(pluginsDir);
  const targetStat = await lstat(targetDir);
  if (targetStat.isSymbolicLink() || !targetStat.isDirectory()) {
    throw new ValidationException(
      'Plugin target directory must be a non-symlink directory',
    );
  }
  const targetReal = await realpath(targetDir);
  const pluginsComparable = toComparable(pluginsReal, platform);
  const targetComparable = toComparable(targetReal, platform);
  if (
    targetComparable === pluginsComparable ||
    !isSameOrInside(targetComparable, pluginsComparable, platform)
  ) {
    throw new ValidationException(
      'Refusing to remove directory outside configured plugins root',
    );
  }
  await rm(targetReal, { recursive: true, force: true });
}
