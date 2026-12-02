import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  buildPreinstalledWallpaperManifest,
  DEFAULT_WALLPAPER_PLUGIN_ID,
  ensurePreinstalledWallpaperPlugin,
  PREINSTALLED_WALLPAPER_VERSION,
  WALLPAPER_INSTALL_MARKER_FILE,
} from '@/settings/plugins/preinstalled-wallpaper';

describe('preinstalled-wallpaper', () => {
  let root: string;
  let pluginsDir: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pkgsteward-preinstalled-wp-'));
    pluginsDir = join(root, 'plugins');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('defaults blurPx to 0 in the preinstalled manifest schema', () => {
    const manifest = buildPreinstalledWallpaperManifest();
    expect(manifest.id).toBe(DEFAULT_WALLPAPER_PLUGIN_ID);
    expect(manifest.version).toBe(PREINSTALLED_WALLPAPER_VERSION);
    const blurField = manifest.settingsSchema.find((f) => f.key === 'blurPx');
    expect(blurField?.defaultValue).toBe(0);
  });

  it('creates fresh manifest.json with blurPx default 0 and preinstalled marker', async () => {
    await ensurePreinstalledWallpaperPlugin(pluginsDir, []);

    const pluginDir = join(pluginsDir, DEFAULT_WALLPAPER_PLUGIN_ID);
    const manifest = JSON.parse(
      readFileSync(join(pluginDir, 'manifest.json'), 'utf8'),
    ) as {
      id: string;
      version: string;
      settingsSchema: Array<{ key: string; defaultValue: unknown }>;
    };
    const marker = JSON.parse(
      readFileSync(join(pluginDir, WALLPAPER_INSTALL_MARKER_FILE), 'utf8'),
    ) as { preinstalled: boolean; sourceKind: string };

    expect(manifest.id).toBe(DEFAULT_WALLPAPER_PLUGIN_ID);
    expect(manifest.version).toBe(PREINSTALLED_WALLPAPER_VERSION);
    expect(
      manifest.settingsSchema.find((f) => f.key === 'blurPx')?.defaultValue,
    ).toBe(0);
    expect(marker.preinstalled).toBe(true);
    expect(marker.sourceKind).toBe('preinstalled');
  });

  it('upgrades stock v1.0.0 preinstalled manifest with legacy blurPx=8 to v1.0.1 with blurPx=0', async () => {
    const pluginDir = join(pluginsDir, DEFAULT_WALLPAPER_PLUGIN_ID);
    mkdirSync(pluginDir, { recursive: true });
    writeFileSync(
      join(pluginDir, 'manifest.json'),
      JSON.stringify(
        {
          $schema: 'pkgsteward-plugin-v1',
          id: DEFAULT_WALLPAPER_PLUGIN_ID,
          name: 'Live Wallpaper Engine',
          version: '1.0.0',
          apiVersion: 1,
          author: 'PkgSteward',
          capabilities: ['live-wallpaper'],
          entry: { kind: 'builtin-wallpaper', file: null },
          settingsSchema: [
            {
              key: 'mode',
              label: 'Wallpaper Mode',
              type: 'string',
              defaultValue: 'off',
            },
            {
              key: 'blurPx',
              label: 'Backdrop Blur',
              type: 'number',
              defaultValue: 8,
              unit: 'px',
            },
          ],
        },
        null,
        2,
      ),
      'utf8',
    );
    writeFileSync(
      join(pluginDir, WALLPAPER_INSTALL_MARKER_FILE),
      JSON.stringify(
        { preinstalled: true, sourceKind: 'preinstalled' },
        null,
        2,
      ),
      'utf8',
    );

    await ensurePreinstalledWallpaperPlugin(pluginsDir, []);

    const upgraded = JSON.parse(
      readFileSync(join(pluginDir, 'manifest.json'), 'utf8'),
    ) as {
      version: string;
      settingsSchema: Array<{ key: string; defaultValue: unknown }>;
    };
    expect(upgraded.version).toBe(PREINSTALLED_WALLPAPER_VERSION);
    expect(
      upgraded.settingsSchema.find((f) => f.key === 'blurPx')?.defaultValue,
    ).toBe(0);
  });

  it('does not overwrite user-customized or non-preinstalled manifests', async () => {
    const pluginDir = join(pluginsDir, DEFAULT_WALLPAPER_PLUGIN_ID);
    mkdirSync(pluginDir, { recursive: true });

    const customManifest = {
      id: DEFAULT_WALLPAPER_PLUGIN_ID,
      name: 'Custom Engine',
      version: '2.0.0',
      apiVersion: 1,
      author: 'Community',
      capabilities: ['live-wallpaper'],
      entry: { kind: 'builtin-wallpaper', file: null },
      settingsSchema: [
        {
          key: 'blurPx',
          label: 'Backdrop Blur',
          type: 'number',
          defaultValue: 12,
          unit: 'px',
        },
      ],
    };
    const originalRaw = JSON.stringify(customManifest, null, 2);
    writeFileSync(join(pluginDir, 'manifest.json'), originalRaw, 'utf8');
    writeFileSync(
      join(pluginDir, WALLPAPER_INSTALL_MARKER_FILE),
      JSON.stringify({ preinstalled: false, sourceKind: 'file' }, null, 2),
      'utf8',
    );

    await ensurePreinstalledWallpaperPlugin(pluginsDir, []);

    expect(readFileSync(join(pluginDir, 'manifest.json'), 'utf8')).toBe(
      originalRaw,
    );
  });

  it('skips creation when wallpaper-engine is marked removed in removedPreinstalled', async () => {
    await ensurePreinstalledWallpaperPlugin(pluginsDir, [
      DEFAULT_WALLPAPER_PLUGIN_ID,
    ]);

    expect(() =>
      readFileSync(
        join(pluginsDir, DEFAULT_WALLPAPER_PLUGIN_ID, 'manifest.json'),
        'utf8',
      ),
    ).toThrow();
  });
});
