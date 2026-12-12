import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync, gzipSync } from 'node:zlib';

jest.mock('node:fs/promises', () => {
  const actual =
    jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises');
  return {
    ...actual,
    lstat: jest.fn(actual.lstat),
    mkdir: jest.fn(actual.mkdir),
    readdir: jest.fn(actual.readdir),
    realpath: jest.fn(actual.realpath),
    rename: jest.fn(actual.rename),
    rm: jest.fn(actual.rm),
  };
});
import { readFileSync } from 'node:fs';
import {
  ConflictException,
  ValidationException,
} from '@/common/exceptions/app.exception';
import { ConfigService } from '@nestjs/config';
import type { PathPlatform } from '@/common/utils/path.util';
import { createDefaultEndpointsSettings } from '@/config/external-endpoints';
import type { AppPathsService } from '@/core/app-paths/app-paths.service';
import type { AuditLogService } from '@/core/audit-log/audit-log.service';
import { MutationGateService } from '@/core/mutation-gate/mutation-gate.service';
import type { PathGuardService } from '@/core/path-guard/path-guard.service';
import { RuntimeConfigService } from '@/core/runtime-config/runtime-config.service';
import { PLUGIN_API_VERSION } from '@/settings/plugins/interfaces/plugin.types';
import {
  hasMatchingMediaMagic,
  isForbiddenIpAddress,
  PluginInstallerService,
} from '@/settings/plugins/plugin-installer.service';
import { PluginRegistryService } from '@/settings/plugins/plugin-registry.service';
import { DEFAULT_PLUGINS_SETTINGS } from '@/config/settings-schema';

function makeSimpleZip(files: { name: string; content: Buffer }[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const comp = deflateRawSync(f.content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(f.content.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, comp);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(comp.length, 20);
    central.writeUInt32LE(f.content.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + comp.length;
  }
  const cBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cBuf, eocd]);
}

function makeSimpleTarGz(name: string, content: Buffer): Buffer {
  const header = Buffer.alloc(512);
  header.write(name, 0, name.length, 'utf8');
  header.write('0000644\0', 100, 8, 'utf8');
  header.write('0000000\0', 108, 8, 'utf8');
  header.write('0000000\0', 116, 8, 'utf8');
  header.write(
    `${content.length.toString(8).padStart(11, '0')}\0`,
    124,
    12,
    'utf8',
  );
  header.write('00000000000\0', 136, 12, 'utf8');
  header.fill(32, 148, 156);
  header.write('0', 156, 1, 'utf8');
  header.write('ustar\0', 257, 6, 'utf8');
  header.write('00', 263, 2, 'utf8');
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += header[i];
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'utf8');
  const rem = content.length % 512;
  const padded =
    rem === 0 ? content : Buffer.concat([content, Buffer.alloc(512 - rem)]);
  return gzipSync(Buffer.concat([header, padded, Buffer.alloc(1024)]));
}

describe('PluginInstallerService', () => {
  let root: string;
  let pluginsDir: string;
  let cacheDir: string;
  let installer: PluginInstallerService;
  let registry: PluginRegistryService;
  let auditLog: { append: jest.Mock };
  let appPaths: AppPathsService;
  let pathGuard: PathGuardService;
  const createdInstallers: PluginInstallerService[] = [];

  const createInstaller = (
    lookup?: (host: string) => Promise<ReadonlyArray<{ address: string }>>,
  ): PluginInstallerService => {
    const instance = new PluginInstallerService(
      registry,
      pathGuard,
      auditLog as unknown as AuditLogService,
      new MutationGateService(),
      appPaths,
      undefined,
      lookup,
    );
    createdInstallers.push(instance);
    return instance;
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pkgsteward-installer-'));
    pluginsDir = join(root, 'plugins');
    cacheDir = join(root, 'cache');
    mkdirSync(pluginsDir, { recursive: true });
    appPaths = { pluginsDir, cacheDir } as AppPathsService;
    pathGuard = {
      isInsideProtectedTree: jest.fn(() => Promise.resolve(false)),
      findDenyReason: jest.fn(() => Promise.resolve(null)),
    } as unknown as PathGuardService;
    registry = new PluginRegistryService(appPaths, pathGuard);
    auditLog = { append: jest.fn(() => Promise.resolve()) };
    installer = new PluginInstallerService(
      registry,
      pathGuard,
      auditLog as unknown as AuditLogService,
      new MutationGateService(),
      appPaths,
    );
  });

  afterEach(async () => {
    await Promise.all([
      installer.onModuleDestroy(),
      ...createdInstallers.splice(0).map((item) => item.onModuleDestroy()),
    ]);
    rmSync(root, { recursive: true, force: true });
  });

  it('does not inspect byte properties on non-Buffer media', () => {
    const input = {
      get length(): number {
        throw new Error('must not inspect non-Buffer input');
      },
    };
    expect(hasMatchingMediaMagic('photo.png', input)).toBe(false);
  });

  it('rejects non-Buffer uploads before reading them', async () => {
    const input = {
      get length(): number {
        throw new Error('must not inspect non-Buffer input');
      },
    } as unknown as Buffer;
    await expect(
      installer.previewInstallFromFile(
        DEFAULT_PLUGINS_SETTINGS,
        'plugin.zip',
        input,
      ),
    ).rejects.toThrow(ValidationException);
    await expect(
      installer.saveWallpaperMedia(
        DEFAULT_PLUGINS_SETTINGS,
        'photo.png',
        input,
      ),
    ).rejects.toThrow(ValidationException);
  });

  it('blocks private, loopback, metadata, and IPv4-mapped IPv6 addresses in SSRF guard', async () => {
    expect(isForbiddenIpAddress('127.0.0.1')).toBe(true);
    expect(isForbiddenIpAddress('169.254.169.254')).toBe(true);
    expect(isForbiddenIpAddress('10.1.2.3')).toBe(true);
    expect(isForbiddenIpAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isForbiddenIpAddress('::ffff:7f00:0001')).toBe(true);
    expect(isForbiddenIpAddress('fe81::1')).toBe(true);
    expect(isForbiddenIpAddress('febf::dead:beef')).toBe(true);
    expect(isForbiddenIpAddress('::7f00:1')).toBe(true);
    expect(isForbiddenIpAddress('64:ff9b::127.0.0.1')).toBe(true);
    expect(isForbiddenIpAddress('2002:7f00:0001::')).toBe(true);
    expect(isForbiddenIpAddress('93.184.216.34')).toBe(false);
    expect(isForbiddenIpAddress('2606:4700:4700::1111')).toBe(false);

    const ssrfInstaller = createInstaller(
      jest.fn(() => Promise.resolve([{ address: '192.168.1.50' }])),
    );
    await expect(
      ssrfInstaller.previewInstallFromUrl(
        { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
        'https://internal.evil.example/plugin.zip',
      ),
    ).rejects.toThrow(ValidationException);
  });

  it.each([
    ['127.0.0.1', '127.0.0.1'],
    ['[::1]', '::1'],
    ['localhost', 'localhost'],
  ])(
    'downloads from the explicitly trusted %s origin using a loopback-only connection',
    async (host, hostname) => {
      const origin = `http://${host}:8123`;
      const lookup = jest.fn(() => Promise.reject(new Error('unexpected DNS')));
      const localInstaller = createInstaller(lookup);
      const fetchMock = jest
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(new Error('unexpected full-URL fetch'));
      const request = jest.spyOn(http, 'request').mockImplementation(() => {
        throw new Error('stop before connecting');
      });
      try {
        await expect(
          localInstaller.previewInstallFromUrl(
            { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [origin] },
            `${origin}/sample.zip?rev=1`,
          ),
        ).rejects.toThrow('stop before connecting');
        expect(request).toHaveBeenCalledWith(
          expect.objectContaining({
            hostname,
            port: '8123',
            path: '/sample.zip?rev=1',
            headers: {
              Host: `${host}:8123`,
              'User-Agent': 'PkgSteward-PluginInstaller/1.0',
            },
          }),
          expect.any(Function),
        );
        expect(lookup).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
        if (host === 'localhost') {
          const options = request.mock.calls[0][0] as http.RequestOptions;
          const onLookup = jest.fn();
          options.lookup?.('localhost', { all: true }, onLookup);
          expect(onLookup).toHaveBeenCalledWith(null, [
            { address: '::1', family: 6 },
            { address: '127.0.0.1', family: 4 },
          ]);
        }
      } finally {
        request.mockRestore();
        fetchMock.mockRestore();
      }
    },
  );

  it('stops at a redirect to a loopback origin that is not on the trusted list', async () => {
    const origin = 'http://127.0.0.1:8123';
    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('unexpected full-URL fetch'));
    const request = jest
      .spyOn(http, 'request')
      .mockImplementation((...args: unknown[]) => {
        const [, respond] = args as [
          http.RequestOptions,
          (res: EventEmitter) => void,
        ];
        const response = Object.assign(new EventEmitter(), {
          statusCode: 302,
          headers: { location: 'http://127.0.0.1:8124/sample.zip' },
        });
        return Object.assign(new EventEmitter(), {
          end: () => {
            respond(response);
            response.emit('end');
          },
        }) as ReturnType<typeof http.request>;
      });
    try {
      await expect(
        installer.previewInstallFromUrl(
          { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [origin] },
          `${origin}/sample.zip`,
        ),
      ).rejects.toThrow('explicitly trusted loopback registries');
      expect(request).toHaveBeenCalledTimes(1);
    } finally {
      request.mockRestore();
      fetchMock.mockRestore();
    }
  });

  it('uses the approved IP for HTTPS but keeps the original Host and TLS identity', async () => {
    const request = jest.spyOn(https, 'request').mockImplementation(() => {
      throw new Error('stop before connecting');
    });
    try {
      const pinnedInstaller = createInstaller(() =>
        Promise.resolve([{ address: '93.184.216.34' }]),
      );
      await expect(
        pinnedInstaller.previewInstallFromUrl(
          DEFAULT_PLUGINS_SETTINGS,
          'https://plugins.example:8443/sample.zip?rev=1',
        ),
      ).rejects.toThrow('stop before connecting');
      expect(request).toHaveBeenCalledWith(
        expect.objectContaining({
          hostname: '93.184.216.34',
          port: 8443,
          path: '/sample.zip?rev=1',
          servername: 'plugins.example',
          rejectUnauthorized: true,
          headers: {
            Host: 'plugins.example:8443',
            'User-Agent': 'PkgSteward-PluginInstaller/1.0',
          },
        }),
        expect.any(Function),
      );
    } finally {
      request.mockRestore();
    }
  });

  it('rejects a lookup result without a usable address before downloading', async () => {
    const request = jest.spyOn(https, 'request').mockImplementation(() => {
      throw new Error('unexpected download');
    });
    try {
      const invalidLookupInstaller = createInstaller(() =>
        Promise.resolve([{ address: ' 93.184.216.34 ' }]),
      );
      await expect(
        invalidLookupInstaller.previewInstallFromUrl(
          DEFAULT_PLUGINS_SETTINGS,
          'https://plugins.example/sample.zip',
        ),
      ).rejects.toThrow(ValidationException);
      expect(request).not.toHaveBeenCalled();
    } finally {
      request.mockRestore();
    }
  });

  it('uses a newly approved HTTPS address after a redirect', async () => {
    const lookup = jest.fn((host: string) =>
      Promise.resolve([
        { address: host === 'plugins.example' ? '93.184.216.34' : '8.8.8.8' },
      ]),
    );
    const redirectInstaller = createInstaller(lookup);

    const request = jest
      .spyOn(https, 'request')
      .mockImplementation((...args: unknown[]) => {
        const [options, respond] = args as [
          https.RequestOptions,
          (res: EventEmitter) => void,
        ];
        const redirect = options.servername === 'plugins.example';
        const response = Object.assign(new EventEmitter(), {
          statusCode: redirect ? 302 : 404,
          headers: redirect
            ? { location: 'https://download.example/sample.zip' }
            : {},
        });
        return Object.assign(new EventEmitter(), {
          end: () => {
            respond(response);
            response.emit('end');
          },
        }) as ReturnType<typeof https.request>;
      });
    try {
      await expect(
        redirectInstaller.previewInstallFromUrl(
          DEFAULT_PLUGINS_SETTINGS,
          'https://plugins.example/sample.zip',
        ),
      ).rejects.toThrow('Remote plugin download failed with HTTP 404');
      expect(lookup).toHaveBeenLastCalledWith('download.example');
      expect(request).toHaveBeenCalledTimes(2);
      expect(request).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          hostname: '8.8.8.8',
          servername: 'download.example',
          path: '/sample.zip',
        }),
        expect.any(Function),
      );
    } finally {
      request.mockRestore();
    }
  });

  it('installs a Wallpaper Engine ZIP via preview -> confirm with high-risk ack and uninstalls cleanly', async () => {
    const zip = makeSimpleZip([
      {
        name: 'aurora-shader/project.json',
        content: Buffer.from(
          JSON.stringify({
            title: 'Aurora Shader',
            type: 'web',
            file: 'index.html',
          }),
        ),
      },
      {
        name: 'aurora-shader/index.html',
        content: Buffer.from(
          '<html><head></head><body><canvas/></body></html>',
        ),
      },
    ]);

    const preview = await installer.previewInstallFromFile(
      { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
      'aurora.zip',
      zip,
    );
    expect(preview.pluginId).toBe('aurora-shader');
    expect(preview.format).toBe('project.json');
    expect(preview.risk.level).toBe('high');
    expect(preview.risk.reasons.map((r) => r.code)).toContain(
      'PLUGIN_SANDBOX_SCRIPT',
    );

    await expect(
      installer.executeInstall(
        { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
        { previewId: preview.previewId, confirm: true, acknowledgedRisks: [] },
        () => Promise.resolve(),
      ),
    ).rejects.toThrow(ValidationException);

    const afterInstall = jest.fn(() => Promise.resolve());
    const installed = await installer.executeInstall(
      { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
      {
        previewId: preview.previewId,
        confirm: true,
        acknowledgedRisks: ['PLUGIN_SANDBOX_SCRIPT'],
      },
      afterInstall,
    );
    expect(installed.pluginId).toBe('aurora-shader');
    expect(existsSync(join(pluginsDir, 'aurora-shader', 'index.html'))).toBe(
      true,
    );
    expect(auditLog.append).toHaveBeenCalledTimes(2);

    const sandboxDoc = await registry.buildSandboxedHtmlDocument(
      {
        ...DEFAULT_PLUGINS_SETTINGS,
        trustedRegistries: [],
        entries: {
          'aurora-shader': { enabled: true, config: {} },
        },
      },
      'aurora-shader',
    );
    expect(sandboxDoc.html).toContain("connect-src 'none'");

    const uninstallPreview = await installer.previewUninstall(
      { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
      'aurora-shader',
    );
    await installer.executeUninstall(
      { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
      { previewId: uninstallPreview.previewId, confirm: true },
      () => Promise.resolve(),
    );
    expect(existsSync(join(pluginsDir, 'aurora-shader'))).toBe(false);
  });

  it('installs npm: package from mocked public metadata and archive requests', async () => {
    const tgz = makeSimpleTarGz(
      'package/package.json',
      Buffer.from(
        JSON.stringify({
          name: 'demo-community-plugin',
          version: '1.2.3',
          description: 'Mock npm plugin',
        }),
      ),
    );
    const npmInstaller = createInstaller(() =>
      Promise.resolve([{ address: '104.16.25.34' }]),
    );
    const request = jest
      .spyOn(https, 'request')
      .mockImplementation((...args: unknown[]) => {
        const [options, respond] = args as [
          https.RequestOptions,
          (res: EventEmitter) => void,
        ];
        const body =
          options.path === '/demo-community-plugin/latest'
            ? Buffer.from(
                JSON.stringify({
                  dist: {
                    tarball: 'https://registry.npmjs.org/demo/-/demo-1.2.3.tgz',
                  },
                }),
              )
            : tgz;
        const response = Object.assign(new EventEmitter(), {
          statusCode: 200,
          headers: {},
        });
        return Object.assign(new EventEmitter(), {
          end: () => {
            respond(response);
            response.emit('data', body);
            response.emit('end');
          },
        }) as ReturnType<typeof https.request>;
      });
    try {
      const preview = await npmInstaller.previewInstallFromUrl(
        { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
        'npm:demo-community-plugin',
      );
      expect(request).toHaveBeenCalledTimes(2);
      expect(request).toHaveBeenLastCalledWith(
        expect.objectContaining({
          hostname: '104.16.25.34',
          servername: 'registry.npmjs.org',
          path: '/demo/-/demo-1.2.3.tgz',
        }),
        expect.any(Function),
      );
      expect(preview.pluginId).toBe('demo-community-plugin');
      expect(preview.format).toBe('package.json');
      expect(preview.risk.reasons.map((r) => r.code)).toContain(
        'PLUGIN_INSTALL_REMOTE',
      );
    } finally {
      request.mockRestore();
    }
  });

  it('saves valid wallpaper PNG with magic byte verification and rejects spoofed files', async () => {
    const fakePng = Buffer.from('NOT_A_PNG_FILE_CONTENT');
    await expect(
      installer.saveWallpaperMedia(
        { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
        'bg.png',
        fakePng,
      ),
    ).rejects.toThrow(ValidationException);

    const realPngHeader = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    const saved = await installer.saveWallpaperMedia(
      { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
      'bg.png',
      realPngHeader,
    );
    expect(saved).toEqual({
      assetPath: 'assets/custom-wallpaper.png',
      mediaType: 'image',
    });
    expect(
      existsSync(
        join(pluginsDir, 'wallpaper-engine', 'assets', 'custom-wallpaper.png'),
      ),
    ).toBe(true);
  });

  it('rejects executeUninstall when targetDir is a symlink without removing target', async () => {
    const victimDir = join(pluginsDir, 'victim-plugin');
    mkdirSync(victimDir, { recursive: true });
    const zip = makeSimpleZip([
      {
        name: 'symlink-plugin/package.json',
        content: Buffer.from(
          JSON.stringify({ name: 'symlink-plugin', version: '1.0.0' }),
        ),
      },
    ]);
    const installPreview = await installer.previewInstallFromFile(
      { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
      'symlink-plugin.zip',
      zip,
    );
    await installer.executeInstall(
      { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
      { previewId: installPreview.previewId, confirm: true },
      () => Promise.resolve(),
    );
    const uninstallPreview = await installer.previewUninstall(
      { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
      'symlink-plugin',
    );
    const targetDir = join(pluginsDir, 'symlink-plugin');
    rmSync(targetDir, { recursive: true, force: true });
    symlinkSync(
      victimDir,
      targetDir,
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const rmMock = fsPromises.rm as jest.MockedFunction<typeof fsPromises.rm>;
    rmMock.mockClear();

    await expect(
      installer.executeUninstall(
        { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
        { previewId: uninstallPreview.previewId, confirm: true },
        () => Promise.resolve(),
      ),
    ).rejects.toThrow(
      'Plugin target directory must be a non-symlink directory',
    );
    expect(rmMock).not.toHaveBeenCalled();
    expect(existsSync(victimDir)).toBe(true);
  });

  it('handles Windows casing differences in executeUninstall and findFolderRealByPluginId', async () => {
    const syntheticRoot = 'C:/Data/Plugins';
    const syntheticManifest = 'C:/Data/Plugins/case-plugin/package.json';
    const upperPluginsReal = 'C:\\DATA\\PLUGINS';
    const lowerTargetReal = 'c:\\data\\plugins\\case-plugin';

    const actual =
      jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises');
    const lstatMock = fsPromises.lstat as jest.MockedFunction<
      typeof fsPromises.lstat
    >;
    const mkdirMock = fsPromises.mkdir as jest.MockedFunction<
      typeof fsPromises.mkdir
    >;
    const realpathMock = fsPromises.realpath as jest.MockedFunction<
      typeof fsPromises.realpath
    >;
    const rmMock = fsPromises.rm as jest.MockedFunction<typeof fsPromises.rm>;

    const normalizeKey = (p: Parameters<typeof fsPromises.lstat>[0]) =>
      String(p).replace(/\\/g, '/').toLowerCase();

    const installerInternal = installer as unknown as {
      platform: PathPlatform;
    };
    const prevPlatform = installerInternal.platform;
    installerInternal.platform = 'win32';

    const resolvePluginsDirSpy = jest
      .spyOn(registry, 'resolvePluginsDir')
      .mockReturnValue(syntheticRoot);
    const discoverSpy = jest.spyOn(registry, 'discover').mockResolvedValue({
      apiVersion: PLUGIN_API_VERSION,
      runtimeMode: 'sandboxed-web',
      pluginsEnabled: true,
      allowLocalPlugins: true,
      preinstalledAvailable: false,
      pluginsDir: syntheticRoot,
      extensionPoints: [],
      discovered: [
        {
          id: 'case-plugin',
          name: 'Case Plugin',
          version: '1.0.0',
          apiVersion: PLUGIN_API_VERSION,
          format: 'package.json',
          entry: { kind: 'none', file: null },
          description: null,
          author: null,
          homepage: null,
          capabilities: [],
          minAppVersion: null,
          manifestPath: syntheticManifest,
          source: 'local',
          preinstalled: false,
          removable: true,
          origin: { kind: 'file', sourceUrl: null, installedAt: null },
          enabled: false,
          config: {},
          settingsSchema: [],
        },
      ],
      invalid: [],
    });

    mkdirMock.mockImplementation((p, ...rest) => {
      if (normalizeKey(p).startsWith('c:/data/plugins')) {
        return Promise.resolve(undefined);
      }
      return actual.mkdir(p, ...rest);
    });
    lstatMock.mockImplementation((p, ...rest) => {
      const key = normalizeKey(p);
      if (key === 'c:/data/plugins' || key === 'c:/data/plugins/case-plugin') {
        return Promise.resolve({
          isSymbolicLink: () => false,
          isDirectory: () => true,
        } as Awaited<ReturnType<typeof fsPromises.lstat>>);
      }
      return actual.lstat(p, ...rest);
    });
    realpathMock.mockImplementation((p, ...rest) => {
      const key = normalizeKey(p);
      if (key === 'c:/data/plugins') {
        return Promise.resolve(upperPluginsReal);
      }
      if (key === 'c:/data/plugins/case-plugin') {
        return Promise.resolve(lowerTargetReal);
      }
      return actual.realpath(p, ...rest);
    });
    rmMock.mockImplementation((p, ...rest) => {
      if (normalizeKey(p).startsWith('c:/data/plugins')) {
        return Promise.resolve();
      }
      return actual.rm(p, ...rest);
    });

    try {
      const uninstallPreview = await installer.previewUninstall(
        { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
        'case-plugin',
      );
      expect(uninstallPreview.targetDir).toBe(lowerTargetReal);

      lstatMock.mockClear();
      realpathMock.mockClear();
      rmMock.mockClear();

      await expect(
        installer.executeUninstall(
          { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
          { previewId: uninstallPreview.previewId, confirm: true },
          () => Promise.resolve(),
        ),
      ).resolves.toBeUndefined();

      expect(lstatMock).toHaveBeenCalledWith(lowerTargetReal);
      expect(realpathMock).toHaveBeenCalledWith(lowerTargetReal);
      expect(rmMock).toHaveBeenCalledWith(lowerTargetReal, {
        recursive: true,
        force: true,
      });
    } finally {
      installerInternal.platform = prevPlatform;
      lstatMock.mockImplementation(actual.lstat);
      mkdirMock.mockImplementation(actual.mkdir);
      realpathMock.mockImplementation(actual.realpath);
      rmMock.mockImplementation(actual.rm);
      resolvePluginsDirSpy.mockRestore();
      discoverSpy.mockRestore();
    }
  });

  it('blocks executeInstall and executeUninstall before gate.tryEnter when any reader is active', async () => {
    const zip = makeSimpleZip([
      {
        name: 'reader-plugin/package.json',
        content: Buffer.from(
          JSON.stringify({ name: 'reader-plugin', version: '1.0.0' }),
        ),
      },
    ]);
    const gate = new MutationGateService();
    const tryEnterSpy = jest.spyOn(gate, 'tryEnter');
    const pathGuard = {
      isInsideProtectedTree: jest.fn(() => Promise.resolve(false)),
      findDenyReason: jest.fn(() => Promise.resolve(null)),
    } as unknown as PathGuardService;
    const guardedInstaller = new PluginInstallerService(
      registry,
      pathGuard,
      auditLog as unknown as AuditLogService,
      gate,
    );

    const installPreview = await guardedInstaller.previewInstallFromFile(
      { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
      'reader-plugin.zip',
      zip,
    );

    const readLease1 = gate.enterRead();
    await expect(
      guardedInstaller.executeInstall(
        { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
        { previewId: installPreview.previewId, confirm: true },
        () => Promise.resolve(),
      ),
    ).rejects.toThrow(ConflictException);
    expect(tryEnterSpy).not.toHaveBeenCalled();
    gate.leaveRead(readLease1);

    await guardedInstaller.executeInstall(
      { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
      { previewId: installPreview.previewId, confirm: true },
      () => Promise.resolve(),
    );
    const uninstallPreview = await guardedInstaller.previewUninstall(
      { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
      'reader-plugin',
    );
    tryEnterSpy.mockClear();

    const readLease2 = gate.enterRead();
    await expect(
      guardedInstaller.executeUninstall(
        { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
        { previewId: uninstallPreview.previewId, confirm: true },
        () => Promise.resolve(),
      ),
    ).rejects.toThrow(ConflictException);
    expect(tryEnterSpy).not.toHaveBeenCalled();
    gate.leaveRead(readLease2);
  });

  it('uses 2-phase backup-and-swap on upgrade, restores backup on failure, and hides dot directories from discovery', async () => {
    const v1Zip = makeSimpleZip([
      {
        name: 'swap-plugin/package.json',
        content: Buffer.from(
          JSON.stringify({ name: 'swap-plugin', version: '1.0.0' }),
        ),
      },
    ]);
    const p1 = await installer.previewInstallFromFile(
      { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
      'swap-plugin-1.zip',
      v1Zip,
    );
    await installer.executeInstall(
      { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
      { previewId: p1.previewId, confirm: true },
      () => Promise.resolve(),
    );

    // Hidden .staging-* / .backup-* dirs must not surface as invalid manifests.
    mkdirSync(join(pluginsDir, '.staging-orphan'), { recursive: true });
    mkdirSync(join(pluginsDir, '.backup-orphan'), { recursive: true });
    const catalog = await registry.discover({
      ...DEFAULT_PLUGINS_SETTINGS,
      trustedRegistries: [],
    });
    expect(catalog.invalid).toEqual([]);

    // Failure in onAfterInstall restores v1 from .backup-* and logs failed audit.
    const v2Zip = makeSimpleZip([
      {
        name: 'swap-plugin/package.json',
        content: Buffer.from(
          JSON.stringify({ name: 'swap-plugin', version: '2.0.0' }),
        ),
      },
    ]);
    const p2Fail = await installer.previewInstallFromFile(
      { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
      'swap-plugin-2.zip',
      v2Zip,
    );
    auditLog.append.mockClear();
    await expect(
      installer.executeInstall(
        { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
        { previewId: p2Fail.previewId, confirm: true },
        () => Promise.reject(new Error('settings write failed')),
      ),
    ).rejects.toThrow('settings write failed');
    const restoredPkg = JSON.parse(
      readFileSync(join(pluginsDir, 'swap-plugin', 'package.json'), 'utf8'),
    ) as { version: string };
    expect(restoredPkg.version).toBe('1.0.0');
    expect(auditLog.append).toHaveBeenLastCalledWith(
      expect.objectContaining({
        operation: 'plugins.install',
        phase: 'result',
        result: 'failed',
      }),
    );

    // Failure during second rename (staging -> target) also restores backup cleanly.
    const p2RenameFail = await installer.previewInstallFromFile(
      { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
      'swap-plugin-2.zip',
      v2Zip,
    );
    const actual =
      jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises');
    const renameMock = fsPromises.rename as jest.MockedFunction<
      typeof fsPromises.rename
    >;
    let renameCall = 0;
    renameMock.mockImplementation((from, to) => {
      renameCall += 1;
      if (renameCall === 2) {
        return Promise.reject(new Error('swap rename failed'));
      }
      return actual.rename(from, to);
    });
    try {
      await expect(
        installer.executeInstall(
          { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
          { previewId: p2RenameFail.previewId, confirm: true },
          () => Promise.resolve(),
        ),
      ).rejects.toThrow('swap rename failed');
    } finally {
      renameMock.mockImplementation(actual.rename);
    }
    const stillV1 = JSON.parse(
      readFileSync(join(pluginsDir, 'swap-plugin', 'package.json'), 'utf8'),
    ) as { version: string };
    expect(stillV1.version).toBe('1.0.0');

    // Successful upgrade swaps to v2 and removes backup directory.
    const p2Ok = await installer.previewInstallFromFile(
      { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
      'swap-plugin-2.zip',
      v2Zip,
    );
    await installer.executeInstall(
      { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
      { previewId: p2Ok.previewId, confirm: true },
      () => Promise.resolve(),
    );
    const upgradedPkg = JSON.parse(
      readFileSync(join(pluginsDir, 'swap-plugin', 'package.json'), 'utf8'),
    ) as { version: string };
    expect(upgradedPkg.version).toBe('2.0.0');
  });

  it('rejects invalid JSON metadata from npm registry with ValidationException', async () => {
    const badJsonInstaller = createInstaller(() =>
      Promise.resolve([{ address: '93.184.216.34' }]),
    );
    const request = jest
      .spyOn(https, 'request')
      .mockImplementation((...args: unknown[]) => {
        const [, respond] = args as [
          https.RequestOptions,
          (res: EventEmitter) => void,
        ];
        const response = Object.assign(new EventEmitter(), {
          statusCode: 200,
          headers: { 'content-type': 'application/json' },
        });
        return Object.assign(new EventEmitter(), {
          end: () => {
            respond(response);
            response.emit('data', Buffer.from('not-valid-json{', 'utf8'));
            response.emit('end');
          },
        }) as ReturnType<typeof https.request>;
      });
    try {
      await expect(
        badJsonInstaller.previewInstallFromUrl(
          { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
          'npm:broken-pkg',
        ),
      ).rejects.toThrow(
        'Invalid JSON metadata returned for npm package "broken-pkg"',
      );
    } finally {
      request.mockRestore();
    }
  });

  it('stages plugin install previews on disk under <cacheDir>/plugin-previews, sweeps orphans on init, and cleans up on execute/expiry/eviction/destroy', async () => {
    const cacheDir = join(root, 'cache');
    const previewCacheRoot = join(cacheDir, 'plugin-previews');
    mkdirSync(join(previewCacheRoot, 'orphan-crash-dir'), { recursive: true });

    const appPaths = { pluginsDir, cacheDir } as AppPathsService;
    const pathGuard = {
      isInsideProtectedTree: jest.fn(() => Promise.resolve(false)),
      findDenyReason: jest.fn(() => Promise.resolve(null)),
    } as unknown as PathGuardService;
    const diskInstaller = new PluginInstallerService(
      registry,
      pathGuard,
      auditLog as unknown as AuditLogService,
      new MutationGateService(),
      appPaths,
    );

    await diskInstaller.onModuleInit();
    expect(existsSync(join(previewCacheRoot, 'orphan-crash-dir'))).toBe(false);

    const zip = makeSimpleZip([
      {
        name: 'disk-staged/package.json',
        content: Buffer.from(
          JSON.stringify({ name: 'disk-staged', version: '1.0.0' }),
        ),
      },
      {
        name: 'disk-staged/assets/readme.txt',
        content: Buffer.from('hello disk staging'),
      },
    ]);

    const p1 = await diskInstaller.previewInstallFromFile(
      { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
      'disk-staged.zip',
      zip,
    );
    const stagedDir1 = join(previewCacheRoot, p1.previewId);
    expect(existsSync(join(stagedDir1, 'package.json'))).toBe(true);
    expect(existsSync(join(stagedDir1, 'assets', 'readme.txt'))).toBe(true);

    // Stored preview must not retain in-memory Buffer[]
    const internalPreviews = (
      diskInstaller as unknown as {
        previews: Map<string, Record<string, unknown>>;
      }
    ).previews;
    const storedEntry = internalPreviews.get(p1.previewId)!;
    expect(storedEntry.stagedDir).toBe(stagedDir1);
    expect(storedEntry.files).toBeUndefined();

    // executeInstall copies from stagedDir and removes stagedDir in finally
    await diskInstaller.executeInstall(
      { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
      { previewId: p1.previewId, confirm: true },
      () => Promise.resolve(),
    );
    expect(existsSync(stagedDir1)).toBe(false);
    expect(
      readFileSync(
        join(pluginsDir, 'disk-staged', 'assets', 'readme.txt'),
        'utf8',
      ),
    ).toBe('hello disk staging');

    // Expiry removes stagedDir cleanly
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      const pExpired = await diskInstaller.previewInstallFromFile(
        { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
        'disk-staged.zip',
        zip,
      );
      const expiredDir = join(previewCacheRoot, pExpired.previewId);
      expect(existsSync(expiredDir)).toBe(true);
      nowSpy.mockReturnValue(1_000_000 + 11 * 60 * 1000);
      await expect(
        diskInstaller.executeInstall(
          { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
          { previewId: pExpired.previewId, confirm: true },
          () => Promise.resolve(),
        ),
      ).rejects.toThrow('Plugin preview expired');
      expect(existsSync(expiredDir)).toBe(false);
    } finally {
      nowSpy.mockRestore();
    }

    // Eviction by MAX_STORED_PREVIEWS removes the oldest stagedDir
    const createdIds: string[] = [];
    for (let i = 0; i < 21; i += 1) {
      const p = await diskInstaller.previewInstallFromFile(
        { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
        'disk-staged.zip',
        zip,
      );
      createdIds.push(p.previewId);
    }
    expect(existsSync(join(previewCacheRoot, createdIds[0]))).toBe(false);
    expect(existsSync(join(previewCacheRoot, createdIds[20]))).toBe(true);

    // onModuleDestroy clears previews and removes active stagedDir
    const pDestroy = await diskInstaller.previewInstallFromFile(
      { ...DEFAULT_PLUGINS_SETTINGS, trustedRegistries: [] },
      'disk-staged.zip',
      zip,
    );
    const destroyDir = join(previewCacheRoot, pDestroy.previewId);
    expect(existsSync(destroyDir)).toBe(true);
    await diskInstaller.onModuleDestroy();
    expect(existsSync(destroyDir)).toBe(false);
    expect(internalPreviews.size).toBe(0);
  });

  it('rejects missing stagedDir, symlinked/deleted staged files, and escaping relative paths cleanly without leaving partial staging', async () => {
    const pluginSettings = {
      ...DEFAULT_PLUGINS_SETTINGS,
      trustedRegistries: [],
    };
    const previewCacheRoot = join(cacheDir, 'plugin-previews');

    // Seed an existing plugin v1 to confirm failures never overwrite target
    const v1Zip = makeSimpleZip([
      {
        name: 'safe-plugin/package.json',
        content: Buffer.from(
          JSON.stringify({ name: 'safe-plugin', version: '1.0.0' }),
        ),
      },
      {
        name: 'safe-plugin/readme.txt',
        content: Buffer.from('v1-content'),
      },
    ]);
    const pV1 = await installer.previewInstallFromFile(
      pluginSettings,
      'safe-plugin-v1.zip',
      v1Zip,
    );
    await installer.executeInstall(
      pluginSettings,
      { previewId: pV1.previewId, confirm: true },
      () => Promise.resolve(),
    );

    const v2Zip = makeSimpleZip([
      {
        name: 'safe-plugin/package.json',
        content: Buffer.from(
          JSON.stringify({ name: 'safe-plugin', version: '2.0.0' }),
        ),
      },
      {
        name: 'safe-plugin/readme.txt',
        content: Buffer.from('v2-content'),
      },
    ]);

    // (a1) Missing stagedDir before executeInstall -> ConflictException (not raw ENOENT)
    const pMissingDir = await installer.previewInstallFromFile(
      pluginSettings,
      'safe-plugin-v2.zip',
      v2Zip,
    );
    rmSync(join(previewCacheRoot, pMissingDir.previewId), {
      recursive: true,
      force: true,
    });
    await expect(
      installer.executeInstall(
        pluginSettings,
        { previewId: pMissingDir.previewId, confirm: true },
        () => Promise.resolve(),
      ),
    ).rejects.toThrow(ConflictException);
    expect(
      readdirSync(pluginsDir).filter((n) => n.startsWith('.staging-')),
    ).toEqual([]);
    expect(
      readFileSync(join(pluginsDir, 'safe-plugin', 'readme.txt'), 'utf8'),
    ).toBe('v1-content');

    // (a2) Missing staged file inside stagedDir -> ConflictException
    const pMissingFile = await installer.previewInstallFromFile(
      pluginSettings,
      'safe-plugin-v2.zip',
      v2Zip,
    );
    rmSync(join(previewCacheRoot, pMissingFile.previewId, 'readme.txt'));
    await expect(
      installer.executeInstall(
        pluginSettings,
        { previewId: pMissingFile.previewId, confirm: true },
        () => Promise.resolve(),
      ),
    ).rejects.toThrow(ConflictException);
    expect(
      readdirSync(pluginsDir).filter((n) => n.startsWith('.staging-')),
    ).toEqual([]);
    expect(
      readFileSync(join(pluginsDir, 'safe-plugin', 'readme.txt'), 'utf8'),
    ).toBe('v1-content');

    // (a3) Staged file replaced by symlink -> ValidationException
    const outsideSecret = join(root, 'outside-secret.txt');
    writeFileSync(outsideSecret, 'SECRET', 'utf8');
    const pSymlinkFile = await installer.previewInstallFromFile(
      pluginSettings,
      'safe-plugin-v2.zip',
      v2Zip,
    );
    const stagedReadme = join(
      previewCacheRoot,
      pSymlinkFile.previewId,
      'readme.txt',
    );
    rmSync(stagedReadme);
    const actual =
      jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises');
    const lstatMock = fsPromises.lstat as jest.MockedFunction<
      typeof fsPromises.lstat
    >;
    let restoreLstat = false;
    try {
      symlinkSync(outsideSecret, stagedReadme, 'file');
    } catch {
      // On unprivileged Windows without Developer Mode, mock lstat to simulate a symlink.
      writeFileSync(stagedReadme, 'placeholder', 'utf8');
      lstatMock.mockImplementation(async (p, ...rest) => {
        if (String(p) === stagedReadme) {
          return {
            isSymbolicLink: () => true,
            isFile: () => false,
            isDirectory: () => false,
          } as Awaited<ReturnType<typeof fsPromises.lstat>>;
        }
        return actual.lstat(p, ...rest);
      });
      restoreLstat = true;
    }
    try {
      await expect(
        installer.executeInstall(
          pluginSettings,
          { previewId: pSymlinkFile.previewId, confirm: true },
          () => Promise.resolve(),
        ),
      ).rejects.toThrow(ValidationException);
    } finally {
      if (restoreLstat) {
        lstatMock.mockImplementation(actual.lstat);
      }
    }
    expect(
      readdirSync(pluginsDir).filter((n) => n.startsWith('.staging-')),
    ).toEqual([]);
    expect(
      readFileSync(join(pluginsDir, 'safe-plugin', 'readme.txt'), 'utf8'),
    ).toBe('v1-content');

    // (b) Escaping relativePath in preview rejects with ValidationException
    const pEscape = await installer.previewInstallFromFile(
      pluginSettings,
      'safe-plugin-v2.zip',
      v2Zip,
    );
    const internal = (
      installer as unknown as {
        previews: Map<string, { fileRelativePaths: string[] }>;
      }
    ).previews.get(pEscape.previewId)!;
    internal.fileRelativePaths = ['../outside-escape.txt'];
    await expect(
      installer.executeInstall(
        pluginSettings,
        { previewId: pEscape.previewId, confirm: true },
        () => Promise.resolve(),
      ),
    ).rejects.toThrow(ValidationException);
    expect(existsSync(join(previewCacheRoot, pEscape.previewId))).toBe(false);
  });

  it('onModuleInit skips non-directory entries in plugin-previews and warns on non-ENOENT readdir errors', async () => {
    const previewCacheRoot = join(cacheDir, 'plugin-previews');
    mkdirSync(join(previewCacheRoot, 'orphan-dir'), { recursive: true });
    writeFileSync(join(previewCacheRoot, 'keep-file.txt'), 'marker', 'utf8');

    await installer.onModuleInit();
    expect(existsSync(join(previewCacheRoot, 'orphan-dir'))).toBe(false);
    expect(existsSync(join(previewCacheRoot, 'keep-file.txt'))).toBe(true);

    const actual =
      jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises');
    const readdirMock = fsPromises.readdir as jest.MockedFunction<
      typeof fsPromises.readdir
    >;
    readdirMock.mockRejectedValueOnce(
      Object.assign(new Error('EACCES: denied'), { code: 'EACCES' }),
    );
    const warnSpy = jest
      .spyOn(
        (
          installer as unknown as {
            logger: { warn: (...a: unknown[]) => void };
          }
        ).logger,
        'warn',
      )
      .mockImplementation(() => undefined);
    try {
      await expect(installer.onModuleInit()).resolves.toBeUndefined();
      expect(warnSpy).toHaveBeenCalledTimes(1);
    } finally {
      readdirMock.mockImplementation(actual.readdir);
      warnSpy.mockRestore();
    }
  });

  it('hot-reloads GitHub and codeload origins dynamically from RuntimeConfigService on previewInstallFromUrl', async () => {
    const localAppPaths = { pluginsDir, cacheDir } as AppPathsService;
    const localPathGuard = {
      isInsideProtectedTree: jest.fn(() => Promise.resolve(false)),
      findDenyReason: jest.fn(() => Promise.resolve(null)),
    } as unknown as PathGuardService;
    const runtimeConfig = new RuntimeConfigService(new ConfigService({}));
    const lookup = jest.fn(() =>
      Promise.resolve([{ address: '93.184.216.34' }]),
    );
    const liveInstaller = new PluginInstallerService(
      registry,
      localPathGuard,
      auditLog as unknown as AuditLogService,
      new MutationGateService(),
      localAppPaths,
      runtimeConfig,
      lookup,
    );

    const fetchMock = jest
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('unexpected full-URL fetch'));
    const requestSpy = jest.spyOn(https, 'request').mockImplementation(() => {
      throw new Error('stop before connecting');
    });

    try {
      runtimeConfig.applyEndpointsUpdate({
        ...createDefaultEndpointsSettings(),
        githubOrigin: 'https://git.mirror.example',
        githubCodeloadOrigin: 'https://codeload.mirror.example',
      });

      await expect(
        liveInstaller.previewInstallFromUrl(
          DEFAULT_PLUGINS_SETTINGS,
          'https://git.mirror.example/acme/demo-wall',
        ),
      ).rejects.toThrow('stop before connecting');

      expect(lookup).toHaveBeenCalledWith('codeload.mirror.example');
      const reqOptions = requestSpy.mock
        .calls[0][0] as unknown as https.RequestOptions;
      expect(reqOptions).toMatchObject({
        hostname: '93.184.216.34',
        servername: 'codeload.mirror.example',
        path: '/acme/demo-wall/zip/refs/heads/main',
        headers: {
          Host: 'codeload.mirror.example',
        },
      });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      requestSpy.mockRestore();
      fetchMock.mockRestore();
      await liveInstaller.onModuleDestroy();
    }
  });
});
