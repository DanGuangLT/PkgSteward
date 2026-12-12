import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import {
  ConflictException,
  ValidationException,
} from '@/common/exceptions/app.exception';
import { DEFAULT_PLUGINS_SETTINGS } from '@/config/settings-schema';
import type { AppPathsService } from '@/core/app-paths/app-paths.service';
import type { AuditLogService } from '@/core/audit-log/audit-log.service';
import { DomainEventsService } from '@/core/events/domain-events.service';
import { MutationGateService } from '@/core/mutation-gate/mutation-gate.service';
import type { PathGuardService } from '@/core/path-guard/path-guard.service';
import { PluginCatalogRegistry } from '@/core/plugins/plugin-catalog.registry';
import { RuntimeConfigService } from '@/core/runtime-config/runtime-config.service';
import type { IDriveDetector } from '@/platform/interfaces/drive-detector.interface';
import { PluginInstallerService } from '@/plugins/plugin-installer.service';
import {
  createDefaultPluginRegistryFs,
  PluginRegistryService,
  type IPluginRegistryFs,
} from '@/plugins/plugin-registry.service';
import { PluginsModule } from '@/plugins/plugins.module';
import { PluginsService } from '@/plugins/plugins.service';
import { SettingsService } from '@/settings/settings.service';

describe('PluginsService & PluginsModule', () => {
  let root: string;

  const createFixture = (fsOverride?: IPluginRegistryFs) => {
    const dataDir = join(root, 'data');
    const appPaths = {
      dataDir,
      logsDir: join(dataDir, 'logs'),
      cacheDir: join(dataDir, 'cache'),
      pluginsDir: join(dataDir, 'plugins'),
      settingsFilePath: join(dataDir, 'settings.json'),
      auditLogFilePath: join(dataDir, 'logs', 'dangerous-operations.jsonl'),
      appInstallDir: join(root, 'app'),
      sourceCheckoutDir: root,
    } as AppPathsService;

    const runtimeConfig = new RuntimeConfigService(new ConfigService({}));
    const pathGuard = {
      reloadScanRoots: jest.fn(),
      isInsideProtectedTree: jest.fn(() => Promise.resolve(false)),
      findDenyReason: jest.fn(() => Promise.resolve(null)),
    };
    const auditLog = {
      append: jest.fn((record: unknown) => {
        void record;
        return Promise.resolve();
      }),
    };
    const gate = new MutationGateService();
    const events = new DomainEventsService();
    const catalogRegistry = new PluginCatalogRegistry();
    const driveDetector: IDriveDetector = {
      listFixedDrives: jest.fn(() => Promise.resolve(['C:\\', 'D:\\'])),
    };

    const settingsService = new SettingsService(
      appPaths,
      runtimeConfig,
      pathGuard as unknown as PathGuardService,
      auditLog as unknown as AuditLogService,
      gate,
      events,
      catalogRegistry,
      driveDetector,
    );

    const registryFs = fsOverride ?? createDefaultPluginRegistryFs();
    const pluginRegistry = new PluginRegistryService(
      appPaths,
      pathGuard as unknown as PathGuardService,
      registryFs,
    );
    const pluginInstaller = new PluginInstallerService(
      pluginRegistry,
      pathGuard as unknown as PathGuardService,
      auditLog as unknown as AuditLogService,
      gate,
      appPaths,
      runtimeConfig,
    );
    const pluginsService = new PluginsService(
      settingsService,
      pluginRegistry,
      pluginInstaller,
      gate,
      auditLog as unknown as AuditLogService,
      registryFs,
    );
    const moduleLifecycle = new PluginsModule(
      catalogRegistry,
      pluginRegistry,
      pluginInstaller,
      pluginsService,
      events,
    );

    return {
      root,
      appPaths,
      auditLog,
      gate,
      events,
      catalogRegistry,
      settingsService,
      pluginRegistry,
      pluginInstaller,
      pluginsService,
      moduleLifecycle,
    };
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pkgsteward-plugins-svc-'));
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('registers catalog provider on init, installs preinstalled wallpaper, handles uninstall/restore & plugins reset event, and unregisters on destroy', async () => {
    const f = createFixture();
    expect(f.catalogRegistry.hasProvider()).toBe(false);

    await f.moduleLifecycle.onModuleInit();
    expect(f.catalogRegistry.hasProvider()).toBe(true);

    const initial = await f.settingsService.getSnapshot();
    expect(
      initial.plugins.discovered.some((p) => p.id === 'wallpaper-engine'),
    ).toBe(true);
    expect(initial.plugins.preinstalledAvailable).toBe(false);

    const uninstallPreview =
      await f.pluginsService.previewPluginUninstall('wallpaper-engine');
    expect(uninstallPreview.preinstalled).toBe(true);

    const afterUninstall = await f.pluginsService.executePluginUninstall({
      previewId: uninstallPreview.previewId,
      confirm: true,
    });
    expect(
      afterUninstall.plugins.discovered.some(
        (p) => p.id === 'wallpaper-engine',
      ),
    ).toBe(false);
    expect(afterUninstall.plugins.preinstalledAvailable).toBe(true);
    expect(afterUninstall.document.plugins.removedPreinstalled).toContain(
      'wallpaper-engine',
    );

    // Calling initializePreinstalledPlugins again respects removedPreinstalled
    await f.pluginsService.initializePreinstalledPlugins();
    const stillRemoved = await f.pluginsService.getPluginsCatalog();
    expect(stillRemoved.discovered).toHaveLength(0);

    // Resetting plugins scope via SettingsService emits settings.plugins-reset and re-provisions wallpaper-engine
    const resetPreview = await f.settingsService.previewReset('plugins');
    const afterReset = await f.settingsService.executePreviewedAction('reset', {
      previewId: resetPreview.previewId,
      confirm: true,
    });
    expect(
      afterReset.plugins.discovered.some((p) => p.id === 'wallpaper-engine'),
    ).toBe(true);

    const restored = await f.pluginsService.restoreDefaultPlugins();
    expect(
      restored.plugins.discovered.some((p) => p.id === 'wallpaper-engine'),
    ).toBe(true);
    expect(restored.plugins.preinstalledAvailable).toBe(false);

    f.moduleLifecycle.onModuleDestroy();
    expect(f.catalogRegistry.hasProvider()).toBe(false);
    const degraded = await f.settingsService.getSnapshot();
    expect(degraded.plugins.discovered).toEqual([]);
  });

  it('enforces MutationGate, reader exclusion, and intent+result audit logs on restoreDefaultPlugins and uploadWallpaperMedia', async () => {
    const f = createFixture();
    await f.moduleLifecycle.onModuleInit();

    const validPng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);

    const token = f.gate.tryEnter()!;
    await expect(f.pluginsService.restoreDefaultPlugins()).rejects.toThrow(
      ConflictException,
    );
    await expect(
      f.pluginsService.uploadWallpaperMedia('bg.png', validPng),
    ).rejects.toThrow(ConflictException);
    f.gate.leave(token);

    const readLease = f.gate.enterRead();
    await expect(f.pluginsService.restoreDefaultPlugins()).rejects.toThrow(
      ConflictException,
    );
    expect(f.gate.isBusy()).toBe(false);

    await expect(
      f.pluginsService.uploadWallpaperMedia('bg.png', validPng),
    ).rejects.toThrow(ConflictException);
    expect(f.gate.isBusy()).toBe(false);
    f.gate.leaveRead(readLease);

    f.auditLog.append.mockClear();
    await f.pluginsService.restoreDefaultPlugins();
    expect(f.auditLog.append).toHaveBeenCalledTimes(2);
    expect(f.auditLog.append.mock.calls[0][0]).toMatchObject({
      operation: 'plugins.restore-defaults',
      phase: 'intent',
    });
    expect(f.auditLog.append.mock.calls[1][0]).toMatchObject({
      operation: 'plugins.restore-defaults',
      phase: 'result',
      result: 'completed',
    });

    f.auditLog.append.mockClear();
    await f.pluginsService.uploadWallpaperMedia('bg.png', validPng);
    expect(f.auditLog.append).toHaveBeenCalledTimes(2);
    expect(f.auditLog.append.mock.calls[0][0]).toMatchObject({
      operation: 'plugins.wallpaper-media',
      phase: 'intent',
    });
    expect(f.auditLog.append.mock.calls[1][0]).toMatchObject({
      operation: 'plugins.wallpaper-media',
      phase: 'result',
      result: 'completed',
    });

    f.auditLog.append.mockClear();
    await expect(
      f.pluginsService.uploadWallpaperMedia(
        'spoof.png',
        Buffer.from('not-a-png'),
      ),
    ).rejects.toThrow(ValidationException);
    expect(f.gate.isBusy()).toBe(false);
    expect(f.auditLog.append).toHaveBeenLastCalledWith(
      expect.objectContaining({
        operation: 'plugins.wallpaper-media',
        phase: 'result',
        result: 'failed',
      }),
    );

    f.moduleLifecycle.onModuleDestroy();
  });

  it('uses injected PLUGIN_REGISTRY_FS port for plugin asset streaming', async () => {
    const fakeStream = Readable.from([Buffer.from('fake-png-bytes')]);
    const createReadStreamMock = jest.fn<
      ReturnType<IPluginRegistryFs['createReadStream']>,
      Parameters<IPluginRegistryFs['createReadStream']>
    >(() => fakeStream);
    const customFs: IPluginRegistryFs = {
      ...createDefaultPluginRegistryFs(),
      createReadStream: createReadStreamMock,
    };
    const f = createFixture(customFs);
    await f.settingsService.updatePluginsOverrides(() => ({
      ...DEFAULT_PLUGINS_SETTINGS,
      enabled: true,
    }));
    const resolveAssetSpy = jest
      .spyOn(f.pluginRegistry, 'resolveSafeAssetPath')
      .mockResolvedValue({
        absolutePath: join(root, 'data', 'plugins', 'demo', 'bg.png'),
        contentType: 'image/png',
      });

    const asset = await f.pluginsService.getPluginAsset('demo', 'bg.png');
    expect(asset.contentType).toBe('image/png');
    expect(asset.stream).toBe(fakeStream);
    expect(createReadStreamMock).toHaveBeenCalledWith(
      join(root, 'data', 'plugins', 'demo', 'bg.png'),
    );
    expect(resolveAssetSpy).toHaveBeenCalled();
  });
});
