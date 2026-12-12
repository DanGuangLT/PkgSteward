import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ISettingsFs } from '@/settings/storage/settings-fs';
import {
  ConflictException,
  NotFoundException,
  ValidationException,
} from '@/common/exceptions/app.exception';
import { STARTUP_CORRUPT_SETTINGS_BACKUP_KEY } from '@/config/config-loader';
import { SETTINGS_SCHEMA_VERSION } from '@/config/settings-schema';
import type { AppPathsService } from '@/core/app-paths/app-paths.service';
import type { AuditLogService } from '@/core/audit-log/audit-log.service';
import { DomainEventsService } from '@/core/events/domain-events.service';
import { MutationGateService } from '@/core/mutation-gate/mutation-gate.service';
import type { PathGuardService } from '@/core/path-guard/path-guard.service';
import { RuntimeConfigService } from '@/core/runtime-config/runtime-config.service';
import type { IDriveDetector } from '@/platform/interfaces/drive-detector.interface';
import { PluginInstallerService } from '@/settings/plugins/plugin-installer.service';
import { PluginRegistryService } from '@/settings/plugins/plugin-registry.service';
import { SettingsService } from '@/settings/settings.service';

describe('SettingsService', () => {
  let root: string;

  const createFixture = (
    env: Record<string, string | undefined> = {},
    fsOverride?: ISettingsFs,
  ) => {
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

    const runtimeConfig = new RuntimeConfigService(
      new ConfigService({
        SCAN_ROOT_PATHS: env.SCAN_ROOT_PATHS ?? '*',
        MAX_SCAN_DEPTH: env.MAX_SCAN_DEPTH ? Number(env.MAX_SCAN_DEPTH) : 0,
        HOST: env.HOST ?? '127.0.0.1',
        PORT: env.PORT ? Number(env.PORT) : 24681,
      }),
    );
    const pathGuard = {
      reloadScanRoots: jest.fn(),
      isInsideProtectedTree: jest.fn((p: string) =>
        Promise.resolve(p.toLowerCase().includes('windows')),
      ),
      findDenyReason: jest.fn((p: string) => {
        const lower = p.trim().toLowerCase();
        if (
          lower.includes('windows') ||
          /^[a-z]:\\?$/.test(lower) ||
          lower === '/'
        ) {
          return Promise.resolve('protected system location');
        }
        return Promise.resolve(null);
      }),
    };
    const auditLog = {
      append: jest.fn((record: unknown) => {
        void record;
        return Promise.resolve();
      }),
    };
    const gate = new MutationGateService();
    const events = new DomainEventsService();
    const scanner = {
      invalidateForConfigChange: jest.fn(() => Promise.resolve()),
    };
    const diskUsage = {
      clearCache: jest.fn(),
    };
    const projects = {
      invalidateAllAfterMutation: jest.fn(),
    };
    events.on('settings.scan-scope-changed', () =>
      scanner.invalidateForConfigChange(),
    );
    events.on('settings.scan-scope-changed', () => {
      diskUsage.clearCache();
    });
    events.on('settings.scan-scope-changed', () => {
      projects.invalidateAllAfterMutation();
    });
    const pluginRegistry = new PluginRegistryService(
      appPaths,
      pathGuard as unknown as PathGuardService,
    );
    const pluginInstaller = new PluginInstallerService(
      pluginRegistry,
      pathGuard as unknown as PathGuardService,
      auditLog as unknown as AuditLogService,
      gate,
    );
    const driveDetector: IDriveDetector = {
      listFixedDrives: jest.fn(() => Promise.resolve(['C:\\', 'D:\\'])),
    };

    const service = new SettingsService(
      appPaths,
      runtimeConfig,
      pathGuard as unknown as PathGuardService,
      auditLog as unknown as AuditLogService,
      gate,
      events,
      pluginRegistry,
      pluginInstaller,
      driveDetector,
      env,
      undefined,
      fsOverride,
    );

    return {
      service,
      appPaths,
      runtimeConfig,
      pathGuard,
      auditLog,
      gate,
      events,
      scanner,
      diskUsage,
      projects,
      pluginRegistry,
      pluginInstaller,
      driveDetector,
    };
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pkgsteward-settings-unit-'));
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('tracks accurate value sources (env vs default vs settings) and preserves env when saving UI preferences', async () => {
    const f = createFixture({ SCAN_ROOT_PATHS: join(root, 'Projects') });
    const initial = await f.service.getSnapshot();
    expect(initial.document.runtime.scanRootPaths).toBe(join(root, 'Projects'));
    expect(initial.sources.runtime.scanRootPaths).toBe('env');
    expect(initial.sources.runtime.maxScanDepth).toBe('default');

    const updated = await f.service.updatePreferences({
      appearance: {
        themePreset: 'ocean',
        fontFamily: 'be-vietnam-pro',
        navigationLayout: 'sidebar',
      },
      behavior: { defaultPageSize: 50 },
    });

    expect(updated.document.appearance.themePreset).toBe('ocean');
    expect(updated.document.appearance.navigationLayout).toBe('sidebar');
    expect(updated.document.behavior.defaultPageSize).toBe(50);
    // Env override must still be preserved because runtime was untouched
    expect(updated.document.runtime.scanRootPaths).toBe(join(root, 'Projects'));
    expect(updated.sources.runtime.scanRootPaths).toBe('env');

    const rawOnDisk = JSON.parse(
      readFileSync(f.appPaths.settingsFilePath, 'utf8'),
    ) as Record<string, unknown>;
    expect(rawOnDisk).not.toHaveProperty('runtime');
  });

  it('rejects privileged runtime/server/plugin-dir fields on PATCH /settings/preferences', async () => {
    const f = createFixture();
    await expect(
      f.service.updatePreferences({ runtime: { scanRootPaths: 'D:\\x' } }),
    ).rejects.toThrow(ValidationException);
    await expect(
      f.service.updatePreferences({ server: { port: 9999 } }),
    ).rejects.toThrow(ValidationException);
    await expect(
      f.service.updatePreferences({ plugins: { allowLocalPlugins: true } }),
    ).rejects.toThrow(ValidationException);
  });

  it('enforces Tier B preview -> confirm -> risk ack, reloads PathGuard & RuntimeConfig, invalidates caches, and writes intent+result audit log', async () => {
    const f = createFixture({ SCAN_ROOT_PATHS: join(root, 'Work') });

    // Expanding back to "*" carries BROAD_SCAN_ROOTS high risk
    const preview = await f.service.previewUpdate({
      runtime: { scanRootPaths: '*', npmCommandTimeoutMs: 15000 },
      server: { port: 24999 },
    });
    expect(preview.clearsScanCache).toBe(true);
    expect(preview.risk.level).toBe('high');
    expect(preview.risk.reasons.map((r) => r.code)).toContain(
      'BROAD_SCAN_ROOTS',
    );
    expect(preview.restartRequiredFields).toContain('server.port');

    // Missing confirm or missing risk ack fails cleanly
    await expect(
      f.service.executePreviewedAction('update', {
        previewId: preview.previewId,
        confirm: false,
      }),
    ).rejects.toThrow(ValidationException);
    await expect(
      f.service.executePreviewedAction('update', {
        previewId: preview.previewId,
        confirm: true,
        acknowledgedRisks: [],
      }),
    ).rejects.toThrow(ValidationException);

    const applied = await f.service.executePreviewedAction('update', {
      previewId: preview.previewId,
      confirm: true,
      acknowledgedRisks: ['BROAD_SCAN_ROOTS'],
    });

    expect(applied.document.runtime.scanRootPaths).toBe('*');
    expect(applied.sources.runtime.scanRootPaths).toBe('settings');
    expect(applied.restartRequiredFields).toEqual(['port']);
    expect(f.runtimeConfig.getNpmCommandTimeoutMs()).toBe(15000);
    expect(f.pathGuard.reloadScanRoots).toHaveBeenCalledWith('*');
    expect(f.scanner.invalidateForConfigChange).toHaveBeenCalledTimes(1);
    expect(f.diskUsage.clearCache).toHaveBeenCalledTimes(1);
    expect(f.projects.invalidateAllAfterMutation).toHaveBeenCalledTimes(1);
    expect(f.auditLog.append).toHaveBeenCalledTimes(2);
    expect(f.auditLog.append.mock.calls[0][0]).toMatchObject({
      operation: 'settings.update',
      phase: 'intent',
    });
    expect(f.auditLog.append.mock.calls[1][0]).toMatchObject({
      operation: 'settings.update',
      phase: 'result',
      result: 'completed',
    });

    // Replay of consumed preview fails
    await expect(
      f.service.executePreviewedAction('update', {
        previewId: preview.previewId,
        confirm: true,
        acknowledgedRisks: ['BROAD_SCAN_ROOTS'],
      }),
    ).rejects.toThrow(NotFoundException);
  });

  it('blocks Tier B execute with 409 CONFLICT when MutationGate or a running job is active', async () => {
    const f = createFixture({ SCAN_ROOT_PATHS: join(root, 'Initial') });
    const preview = await f.service.previewUpdate({
      runtime: { maxScanDepth: 2 },
    });

    const readLease = f.gate.enterRead();
    await expect(
      f.service.executePreviewedAction('update', {
        previewId: preview.previewId,
        confirm: true,
      }),
    ).rejects.toThrow(ConflictException);
    f.gate.leaveRead(readLease);
    expect(f.gate.isBusy()).toBe(false);

    const token = f.gate.tryEnter()!;
    await expect(
      f.service.executePreviewedAction('update', {
        previewId: preview.previewId,
        confirm: true,
      }),
    ).rejects.toThrow(ConflictException);
    f.gate.leave(token);
  });

  it('blocks protected plugin directories and supports export/import (including legacy flat) & reset flows', async () => {
    const f = createFixture();
    const protectedDir =
      process.platform === 'win32'
        ? 'C:\\Windows\\Plugins'
        : join(root, 'fake-windows-dir', 'plugins');
    await expect(
      f.service.previewUpdate({ plugins: { directory: protectedDir } }),
    ).rejects.toThrow(
      'plugins.directory cannot point inside a protected system or application directory',
    );

    // Legacy flat import preview + execute
    const importPreview = await f.service.previewImport({
      SCAN_ROOT_PATHS: join(root, 'LegacyRoot'),
      MAX_SCAN_DEPTH: 3,
      PORT: 24700,
    });
    expect(importPreview.action).toBe('import');
    expect(importPreview.clearsScanCache).toBe(true);
    const imported = await f.service.executePreviewedAction('import', {
      previewId: importPreview.previewId,
      confirm: true,
    });
    expect(imported.document.runtime.scanRootPaths).toBe(
      join(root, 'LegacyRoot'),
    );
    expect(imported.restartRequiredFields).toContain('port');

    // Reset appearance + runtime (widens the legacy scan root back to '*' -> high risk)
    await f.service.updatePreferences({ appearance: { themePreset: 'slate' } });
    const resetPreview = await f.service.previewReset('all');
    expect(resetPreview.action).toBe('reset');
    expect(resetPreview.risk.reasons.map((r) => r.code)).toContain(
      'BROAD_SCAN_ROOTS',
    );
    const afterReset = await f.service.executePreviewedAction('reset', {
      previewId: resetPreview.previewId,
      confirm: true,
      acknowledgedRisks: ['BROAD_SCAN_ROOTS'],
    });
    expect(afterReset.document.appearance.themePreset).toBe('default');
    expect(afterReset.document.runtime.scanRootPaths).toBe('*');
  });

  it('migrates legacy flat settings.json on disk cleanly during updatePreferences', async () => {
    const f = createFixture();
    const fs = await import('node:fs');
    fs.mkdirSync(f.appPaths.dataDir, { recursive: true });
    writeFileSync(
      f.appPaths.settingsFilePath,
      JSON.stringify({ MAX_SCAN_DEPTH: 5 }),
    );
    const snap = await f.service.updatePreferences({
      appearance: { fontScale: 110 },
    });
    expect(snap.document.runtime.maxScanDepth).toBe(5);
    expect(snap.document.appearance.fontScale).toBe(110);
  });

  it('normalizes comma-only scanRootPaths to "*" with BROAD_SCAN_ROOTS risk and blocks junctions targeting protected dirs', async () => {
    const f = createFixture({ SCAN_ROOT_PATHS: join(root, 'Work') });
    const preview = await f.service.previewUpdate({
      runtime: { scanRootPaths: ' , , ' },
    });
    expect(preview.targetDocument.runtime.scanRootPaths).toBe('*');
    expect(preview.risk.level).toBe('high');
    expect(preview.risk.reasons.map((r) => r.code)).toContain(
      'BROAD_SCAN_ROOTS',
    );

    const protectedTarget = join(root, 'fake-windows-dir');
    const junctionPath = join(root, 'safe-plugin-link');
    mkdirSync(protectedTarget, { recursive: true });
    symlinkSync(
      protectedTarget,
      junctionPath,
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    await expect(
      f.service.previewUpdate({
        plugins: { directory: join(junctionPath, 'nested') },
      }),
    ).rejects.toThrow(
      'plugins.directory cannot resolve inside a protected system or application directory',
    );

    // Drive/filesystem root is blocked by findDenyReason
    await expect(
      f.service.previewUpdate({
        plugins: { directory: process.platform === 'win32' ? 'C:\\' : '/' },
      }),
    ).rejects.toThrow(ValidationException);

    // Merged key limit check returns ValidationException (400) rather than raw Error (500)
    const firstBatch = Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [`k${i}`, i]),
    );
    const secondBatch = Object.fromEntries(
      Array.from({ length: 15 }, (_, i) => [`m${i}`, i]),
    );
    await f.service.updatePreferences({ desktop: firstBatch });
    await expect(
      f.service.updatePreferences({ desktop: secondBatch }),
    ).rejects.toThrow(ValidationException);
  });

  it('includes availableDrives in snapshot and supports uninstalling/restoring preinstalled wallpaper plugin', async () => {
    const f = createFixture();
    await f.service.initializePreinstalledPlugins();
    const initial = await f.service.getSnapshot();
    expect(initial.availableDrives).toEqual(['C:\\', 'D:\\']);
    expect(
      initial.plugins.discovered.some((p) => p.id === 'wallpaper-engine'),
    ).toBe(true);
    expect(initial.plugins.preinstalledAvailable).toBe(false);

    const uninstallPreview =
      await f.service.previewPluginUninstall('wallpaper-engine');
    expect(uninstallPreview.preinstalled).toBe(true);

    const afterUninstall = await f.service.executePluginUninstall({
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
    await f.service.initializePreinstalledPlugins();
    const stillRemoved = await f.service.getPluginsCatalog();
    expect(stillRemoved.discovered).toHaveLength(0);

    const restored = await f.service.restoreDefaultPlugins();
    expect(
      restored.plugins.discovered.some((p) => p.id === 'wallpaper-engine'),
    ).toBe(true);
    expect(restored.plugins.preinstalledAvailable).toBe(false);
  });

  it('caches availableDrives across preference updates, refreshes on getSnapshot, deduplicates concurrent probes, and recovers after probe failure', async () => {
    const f = createFixture();
    const listMock = jest.spyOn(f.driveDetector, 'listFixedDrives');

    // 1. Initial getSnapshot populates availableDrives via listFixedDrives
    const snap1 = await f.service.getSnapshot();
    expect(snap1.availableDrives).toEqual(['C:\\', 'D:\\']);
    expect(listMock).toHaveBeenCalledTimes(1);

    // 2. Repeated preference PATCHes reuse cached availableDrives without re-spawning PowerShell
    const pref1 = await f.service.updatePreferences({
      appearance: { surfaceOpacity: 60 },
    });
    const pref2 = await f.service.updatePreferences({
      appearance: { textCustomColor: '#22d3ee', textColorMode: 'custom' },
    });
    expect(pref1.availableDrives).toEqual(['C:\\', 'D:\\']);
    expect(pref2.availableDrives).toEqual(['C:\\', 'D:\\']);
    expect(listMock).toHaveBeenCalledTimes(1);

    // 3. Explicit getSnapshot refreshes availableDrives
    listMock.mockResolvedValueOnce(['C:\\', 'D:\\', 'E:\\']);
    const snap2 = await f.service.getSnapshot();
    expect(snap2.availableDrives).toEqual(['C:\\', 'D:\\', 'E:\\']);
    expect(listMock).toHaveBeenCalledTimes(2);

    // 4. Concurrent getSnapshot calls share one in-flight probe
    let resolvePending!: (value: string[]) => void;
    listMock.mockImplementationOnce(
      () =>
        new Promise<string[]>((resolve) => {
          resolvePending = resolve;
        }),
    );
    const pA = f.service.getSnapshot();
    const pB = f.service.getSnapshot();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(listMock).toHaveBeenCalledTimes(3);
    resolvePending(['C:\\', 'F:\\']);
    const [concurrentA, concurrentB] = await Promise.all([pA, pB]);
    expect(concurrentA.availableDrives).toEqual(['C:\\', 'F:\\']);
    expect(concurrentB.availableDrives).toEqual(['C:\\', 'F:\\']);

    // 5. Probe failure falls back to previous cache without poisoning later probes
    listMock.mockRejectedValueOnce(new Error('WMI timeout'));
    const failedRefresh = await f.service.getSnapshot();
    expect(failedRefresh.availableDrives).toEqual(['C:\\', 'F:\\']);
    expect(listMock).toHaveBeenCalledTimes(4);

    listMock.mockResolvedValueOnce(['C:\\', 'G:\\']);
    const recovered = await f.service.getSnapshot();
    expect(recovered.availableDrives).toEqual(['C:\\', 'G:\\']);
    expect(listMock).toHaveBeenCalledTimes(5);

    // 6. Expired cache TTL triggers a fresh probe even on updatePreferences
    const baseNow = Date.now();
    const nowSpy = jest.spyOn(Date, 'now');
    try {
      nowSpy.mockReturnValue(baseNow + 31_000);
      listMock.mockResolvedValueOnce(['C:\\', 'H:\\']);
      const expiredPref = await f.service.updatePreferences({
        appearance: { surfaceOpacity: 65 },
      });
      expect(expiredPref.availableDrives).toEqual(['C:\\', 'H:\\']);
      expect(listMock).toHaveBeenCalledTimes(6);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('enforces MutationGate, reader exclusion, and intent+result audit logs on updatePreferences, restoreDefaultPlugins, and uploadWallpaperMedia', async () => {
    const f = createFixture();
    const validPng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);

    // 1. Busy MutationGate blocks all three with 409 CONFLICT
    const token = f.gate.tryEnter()!;
    await expect(
      f.service.updatePreferences({ appearance: { fontScale: 105 } }),
    ).rejects.toThrow(ConflictException);
    await expect(f.service.restoreDefaultPlugins()).rejects.toThrow(
      ConflictException,
    );
    await expect(
      f.service.uploadWallpaperMedia('bg.png', validPng),
    ).rejects.toThrow(ConflictException);
    f.gate.leave(token);

    // 2. Active reader leases block all three and always release the gate
    const readLease = f.gate.enterRead();
    await expect(
      f.service.updatePreferences({ appearance: { fontScale: 105 } }),
    ).rejects.toThrow(ConflictException);
    expect(f.gate.isBusy()).toBe(false);

    await expect(f.service.restoreDefaultPlugins()).rejects.toThrow(
      ConflictException,
    );
    expect(f.gate.isBusy()).toBe(false);

    await expect(
      f.service.uploadWallpaperMedia('bg.png', validPng),
    ).rejects.toThrow(ConflictException);
    expect(f.gate.isBusy()).toBe(false);
    f.gate.leaveRead(readLease);

    // 3. Success paths emit intent + completed result audit records
    f.auditLog.append.mockClear();
    await f.service.updatePreferences({ appearance: { fontScale: 105 } });
    expect(f.auditLog.append).toHaveBeenCalledTimes(2);
    expect(f.auditLog.append.mock.calls[0][0]).toMatchObject({
      operation: 'settings.preferences',
      phase: 'intent',
      targets: ['appearance'],
    });
    expect(f.auditLog.append.mock.calls[1][0]).toMatchObject({
      operation: 'settings.preferences',
      phase: 'result',
      result: 'completed',
    });

    f.auditLog.append.mockClear();
    await f.service.restoreDefaultPlugins();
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
    await f.service.uploadWallpaperMedia('bg.png', validPng);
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

    // 4. Failure inside uploadWallpaperMedia records failed result and releases gate
    f.auditLog.append.mockClear();
    await expect(
      f.service.uploadWallpaperMedia('spoof.png', Buffer.from('not-a-png')),
    ).rejects.toThrow(ValidationException);
    expect(f.gate.isBusy()).toBe(false);
    expect(f.auditLog.append).toHaveBeenLastCalledWith(
      expect.objectContaining({
        operation: 'plugins.wallpaper-media',
        phase: 'result',
        result: 'failed',
      }),
    );
  });

  it('surfaces startup/runtime corrupt settings backup path and clears it after writing clean settings', async () => {
    const fHealthy = createFixture();
    const healthySnap = await fHealthy.service.getSnapshot();
    expect(healthySnap.corruptBackupPath).toBeNull();

    // Runtime corrupt settings.json on disk is quarantined rather than throwing 500
    mkdirSync(fHealthy.appPaths.dataDir, { recursive: true });
    writeFileSync(fHealthy.appPaths.settingsFilePath, '{bad-json', 'utf8');
    const degradedSnap = await fHealthy.service.getSnapshot();
    expect(degradedSnap.corruptBackupPath).toBeTruthy();
    expect(
      degradedSnap.corruptBackupPath!.startsWith(fHealthy.appPaths.dataDir),
    ).toBe(true);
    expect(existsSync(degradedSnap.corruptBackupPath!)).toBe(true);
    expect(existsSync(fHealthy.appPaths.settingsFilePath)).toBe(false);

    // Reset preview + execute succeeds and clears corruptBackupPath to null
    const resetPreview = await fHealthy.service.previewReset('all');
    const afterReset = await fHealthy.service.executePreviewedAction('reset', {
      previewId: resetPreview.previewId,
      confirm: true,
    });
    expect(afterReset.corruptBackupPath).toBeNull();
    expect(existsSync(fHealthy.appPaths.settingsFilePath)).toBe(true);

    // Startup backup path from ConfigService is also surfaced until clean write
    const startupBackup = join(
      fHealthy.appPaths.dataDir,
      'settings.json.corrupt.1733550000000.bak',
    );
    const startupService = new SettingsService(
      fHealthy.appPaths,
      fHealthy.runtimeConfig,
      fHealthy.pathGuard as unknown as PathGuardService,
      fHealthy.auditLog as unknown as AuditLogService,
      fHealthy.gate,
      fHealthy.events,
      fHealthy.pluginRegistry,
      fHealthy.pluginInstaller,
      fHealthy.driveDetector,
      {},
      new ConfigService({
        [STARTUP_CORRUPT_SETTINGS_BACKUP_KEY]: startupBackup,
      }),
    );
    const startupSnap = await startupService.getSnapshot();
    expect(startupSnap.corruptBackupPath).toBe(startupBackup);
    const afterPref = await startupService.updatePreferences({
      appearance: { fontScale: 105 },
    });
    expect(afterPref.corruptBackupPath).toBeNull();
    await expect(startupService.onModuleDestroy()).resolves.toBeUndefined();
    expect(readdirSync(fHealthy.appPaths.dataDir).length).toBeGreaterThan(0);
  });

  it('ignores startup corrupt backup paths equal to or outside dataDir and drains in-flight writes on onModuleDestroy', async () => {
    const f = createFixture();
    const invalidStartupService = new SettingsService(
      f.appPaths,
      f.runtimeConfig,
      f.pathGuard as unknown as PathGuardService,
      f.auditLog as unknown as AuditLogService,
      f.gate,
      f.events,
      f.pluginRegistry,
      f.pluginInstaller,
      f.driveDetector,
      {},
      new ConfigService({
        [STARTUP_CORRUPT_SETTINGS_BACKUP_KEY]: f.appPaths.dataDir,
      }),
    );
    expect(
      (await invalidStartupService.getSnapshot()).corruptBackupPath,
    ).toBeNull();

    // onModuleDestroy awaits an in-flight write gated by a deferred promise
    let releaseWrite!: () => void;
    const writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    let enteredWrite!: () => void;
    const writeEntered = new Promise<void>((resolve) => {
      enteredWrite = resolve;
    });
    const serviceAny = f.service as unknown as {
      writeOverridesAtomic: (overrides: unknown) => Promise<void>;
    };
    const writeSpy = jest
      .spyOn(serviceAny, 'writeOverridesAtomic')
      .mockImplementationOnce(async (overrides) => {
        enteredWrite();
        await writeGate;
        writeSpy.mockRestore();
        return serviceAny.writeOverridesAtomic(overrides);
      });

    const updatePromise = f.service.updatePreferences({
      appearance: { fontScale: 110 },
    });
    await writeEntered;

    let destroyed = false;
    const destroyPromise = f.service.onModuleDestroy().then(() => {
      destroyed = true;
    });
    await new Promise<void>((done) => setImmediate(done));
    expect(destroyed).toBe(false);

    releaseWrite();
    await Promise.all([updatePromise, destroyPromise]);
    expect(destroyed).toBe(true);
  });

  it('tracks endpoints sources, rejects endpoints on /preferences, hot-reloads RuntimeConfig on preview -> execute, and supports endpoints reset', async () => {
    const f = createFixture({
      NPM_REGISTRY_URL: 'https://env-registry.example',
      NPM_WEB_HOSTS: 'npmjs.com,npm.example',
    });

    const initial = await f.service.getSnapshot();
    expect(initial.sources.endpoints).toEqual({
      npmRegistryOrigin: 'env',
      yarnRegistryOrigin: 'default',
      npmWebHosts: 'env',
      githubOrigin: 'default',
      githubCodeloadOrigin: 'default',
      advisoryAllowedHosts: 'default',
    });
    expect(initial.document.endpoints.npmRegistryOrigin).toBe(
      'https://env-registry.example',
    );
    expect(initial.document.endpoints.npmWebHosts).toEqual([
      'npmjs.com',
      'npm.example',
    ]);

    await expect(
      f.service.updatePreferences({
        endpoints: { npmRegistryOrigin: 'https://mirror.example' },
      }),
    ).rejects.toThrow(ValidationException);

    const preview = await f.service.previewUpdate({
      endpoints: {
        npmRegistryOrigin: 'https://mirror.example/',
        advisoryAllowedHosts: ['GitHub.com', 'advisory.example'],
      },
    });
    expect(preview.hotReloadFields).toEqual([
      'endpoints.advisoryAllowedHosts',
      'endpoints.npmRegistryOrigin',
    ]);
    expect(preview.restartRequiredFields).toEqual([]);
    expect(preview.risk.level).toBe('high');
    expect(preview.risk.reasons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'EXTERNAL_ENDPOINTS_CHANGED',
          level: 'high',
        }),
      ]),
    );

    await expect(
      f.service.executePreviewedAction('update', {
        previewId: preview.previewId,
        confirm: true,
        acknowledgedRisks: [],
      }),
    ).rejects.toThrow(ValidationException);

    const applied = await f.service.executePreviewedAction('update', {
      previewId: preview.previewId,
      confirm: true,
      acknowledgedRisks: ['EXTERNAL_ENDPOINTS_CHANGED'],
    });
    expect(applied.sources.endpoints.npmRegistryOrigin).toBe('settings');
    expect(applied.sources.endpoints.advisoryAllowedHosts).toBe('settings');
    expect(applied.document.endpoints.npmRegistryOrigin).toBe(
      'https://mirror.example',
    );
    expect(applied.document.endpoints.advisoryAllowedHosts).toEqual([
      'github.com',
      'advisory.example',
    ]);
    expect(f.runtimeConfig.getExternalEndpoints().npmRegistryOrigin).toBe(
      'https://mirror.example',
    );
    expect(f.runtimeConfig.getExternalEndpoints().advisoryAllowedHosts).toEqual(
      ['github.com', 'advisory.example'],
    );
    expect(f.auditLog.append).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'settings.update' }),
    );

    const resetPreview = await f.service.previewReset('endpoints');
    expect(resetPreview.risk.level).toBe('high');
    expect(resetPreview.hotReloadFields).toEqual([
      'endpoints.advisoryAllowedHosts',
      'endpoints.npmRegistryOrigin',
    ]);
    const resetSnap = await f.service.executePreviewedAction('reset', {
      previewId: resetPreview.previewId,
      confirm: true,
      acknowledgedRisks: ['EXTERNAL_ENDPOINTS_CHANGED'],
    });
    expect(resetSnap.sources.endpoints.npmRegistryOrigin).toBe('env');
    expect(resetSnap.document.endpoints.npmRegistryOrigin).toBe(
      'https://env-registry.example',
    );
    expect(f.runtimeConfig.getExternalEndpoints().npmRegistryOrigin).toBe(
      'https://env-registry.example',
    );
  });

  it('uses an injected SETTINGS_FS port for settings reads and plugin asset streaming', async () => {
    const fakeStream = Readable.from([Buffer.from('fake-png-bytes')]);
    const readFileMock = jest.fn<
      ReturnType<ISettingsFs['readFile']>,
      Parameters<ISettingsFs['readFile']>
    >(() =>
      Promise.resolve(
        JSON.stringify({
          schemaVersion: SETTINGS_SCHEMA_VERSION,
          plugins: { enabled: true },
        }),
      ),
    );
    const createReadStreamMock = jest.fn<
      ReturnType<ISettingsFs['createReadStream']>,
      Parameters<ISettingsFs['createReadStream']>
    >(() => fakeStream);
    const customFs: ISettingsFs = {
      readFile: readFileMock,
      writeFile: jest.fn(() => Promise.resolve()),
      mkdir: jest.fn(() => Promise.resolve()),
      rename: jest.fn(() => Promise.resolve()),
      unlink: jest.fn(() => Promise.resolve()),
      lstat: jest.fn(() => Promise.resolve({ isSymbolicLink: () => false })),
      realpath: jest.fn((target) => Promise.resolve(target)),
      createReadStream: createReadStreamMock,
    };
    const f = createFixture({}, customFs);
    const resolveAssetSpy = jest
      .spyOn(f.pluginRegistry, 'resolveSafeAssetPath')
      .mockResolvedValue({
        absolutePath: join(root, 'data', 'plugins', 'demo', 'bg.png'),
        contentType: 'image/png',
      });

    const asset = await f.service.getPluginAsset('demo', 'bg.png');
    expect(asset.contentType).toBe('image/png');
    expect(asset.stream).toBe(fakeStream);
    expect(readFileMock).toHaveBeenCalledWith(
      join(root, 'data', 'settings.json'),
    );
    expect(createReadStreamMock).toHaveBeenCalledWith(
      join(root, 'data', 'plugins', 'demo', 'bg.png'),
    );
    expect(resolveAssetSpy).toHaveBeenCalled();
  });
});
