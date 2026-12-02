import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { IPluginManifest } from '@/settings/plugins/interfaces/plugin.types';
import { PLUGIN_API_VERSION } from '@/settings/plugins/interfaces/plugin.types';

export const DEFAULT_WALLPAPER_PLUGIN_ID = 'wallpaper-engine';

export const PREINSTALLED_WALLPAPER_VERSION = '1.0.1';

export const WALLPAPER_INSTALL_MARKER_FILE = '.pkgsteward-install.json';

function buildManifestFilePayload(): Record<string, unknown> {
  return {
    $schema: 'pkgsteward-plugin-v1',
    id: DEFAULT_WALLPAPER_PLUGIN_ID,
    name: 'Live Wallpaper Engine',
    version: PREINSTALLED_WALLPAPER_VERSION,
    apiVersion: PLUGIN_API_VERSION,
    description:
      'Built-in animated canvas shaders (Aurora, Particles, Waves, Matrix, Mesh) and custom image/video wallpaper engine.',
    author: 'PkgSteward',
    capabilities: ['live-wallpaper'],
    entry: { kind: 'builtin-wallpaper', file: null },
    settingsSchema: buildPreinstalledWallpaperManifest().settingsSchema,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function isStockLegacyPreinstalledManifest(
  manifestPath: string,
  markerPath: string,
): Promise<boolean> {
  try {
    const [markerRaw, manifestRaw] = await Promise.all([
      readFile(markerPath, 'utf8'),
      readFile(manifestPath, 'utf8'),
    ]);
    const marker = JSON.parse(markerRaw.replace(/^\uFEFF/, '')) as unknown;
    if (
      !isRecord(marker) ||
      (marker.preinstalled !== true && marker.sourceKind !== 'preinstalled')
    ) {
      return false;
    }

    const manifest = JSON.parse(manifestRaw.replace(/^\uFEFF/, '')) as unknown;
    if (!isRecord(manifest)) return false;
    if (
      manifest.id !== DEFAULT_WALLPAPER_PLUGIN_ID ||
      manifest.version !== '1.0.0' ||
      manifest.author !== 'PkgSteward' ||
      !isRecord(manifest.entry) ||
      manifest.entry.kind !== 'builtin-wallpaper'
    ) {
      return false;
    }

    const schema = manifest.settingsSchema;
    if (!Array.isArray(schema)) return false;
    return schema.some(
      (field) =>
        isRecord(field) && field.key === 'blurPx' && field.defaultValue === 8,
    );
  } catch {
    return false;
  }
}

export function buildPreinstalledWallpaperManifest(): IPluginManifest {
  return {
    id: DEFAULT_WALLPAPER_PLUGIN_ID,
    name: 'Live Wallpaper Engine',
    version: PREINSTALLED_WALLPAPER_VERSION,
    apiVersion: PLUGIN_API_VERSION,
    format: 'manifest.json',
    entry: { kind: 'builtin-wallpaper', file: null },
    description:
      'Built-in animated canvas shaders (Aurora, Particles, Waves, Matrix, Mesh) and custom image/video wallpaper engine.',
    author: 'PkgSteward',
    capabilities: ['live-wallpaper'],
    settingsSchema: [
      {
        key: 'mode',
        label: 'Wallpaper Mode',
        type: 'string',
        defaultValue: 'off',
        description:
          'off, aurora, particles, waves, matrix, mesh, image, or video',
      },
      {
        key: 'mediaSource',
        label: 'Custom Media Source',
        type: 'string',
        defaultValue: 'local',
        description: 'local or url',
      },
      {
        key: 'mediaUrl',
        label: 'Image / Video URL',
        type: 'string',
        defaultValue: '',
      },
      {
        key: 'mediaAsset',
        label: 'Uploaded Local Media Asset',
        type: 'string',
        defaultValue: '',
      },
      {
        key: 'blurPx',
        label: 'Backdrop Blur',
        type: 'number',
        defaultValue: 0,
        unit: 'px',
      },
      {
        key: 'dimOpacity',
        label: 'Background Dim',
        type: 'number',
        defaultValue: 30,
        unit: '%',
      },
      {
        key: 'surfaceOpacity',
        label: 'Card Surface Opacity',
        type: 'number',
        defaultValue: 86,
        unit: '%',
      },
      {
        key: 'speed',
        label: 'Animation Speed',
        type: 'number',
        defaultValue: 100,
        unit: '%',
      },
      {
        key: 'pauseWhenHidden',
        label: 'Pause When Window Hidden',
        type: 'boolean',
        defaultValue: true,
      },
    ],
  };
}

export async function ensurePreinstalledWallpaperPlugin(
  pluginsDir: string,
  removedPreinstalled: readonly string[],
): Promise<void> {
  if (removedPreinstalled.includes(DEFAULT_WALLPAPER_PLUGIN_ID)) {
    return;
  }

  const pluginFolder = join(pluginsDir, DEFAULT_WALLPAPER_PLUGIN_ID);
  const manifestPath = join(pluginFolder, 'manifest.json');
  const markerPath = join(pluginFolder, WALLPAPER_INSTALL_MARKER_FILE);

  try {
    await stat(manifestPath);
    if (await isStockLegacyPreinstalledManifest(manifestPath, markerPath)) {
      await writeFile(
        manifestPath,
        `${JSON.stringify(buildManifestFilePayload(), null, 2)}\n`,
        'utf8',
      );
    }
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      return;
    }
  }

  await mkdir(pluginFolder, { recursive: true });
  const manifestPayload = buildManifestFilePayload();
  await writeFile(
    manifestPath,
    `${JSON.stringify(manifestPayload, null, 2)}\n`,
    'utf8',
  );
  await writeFile(
    markerPath,
    `${JSON.stringify(
      {
        preinstalled: true,
        sourceKind: 'preinstalled',
        installedAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
}
