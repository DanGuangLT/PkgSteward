import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import {
  ConflictException,
  NotFoundException,
  ValidationException,
} from '@/common/exceptions/app.exception';
import { TtlPreviewStore } from '@/common/stores/ttl-preview.store';
import { toPathPlatform } from '@/common/utils/path.util';
import {
  migrateLegacyFlatSettings,
  parseStructuredSettingsOverrides,
  SETTINGS_SCHEMA_VERSION,
  type IPluginsSettings,
  type ISettingsDocument,
  type ISettingsOverrides,
} from '@/config/settings-schema';
import { AppPathsService } from '@/core/app-paths/app-paths.service';
import { AuditLogService } from '@/core/audit-log/audit-log.service';
import { DomainEventsService } from '@/core/events/domain-events.service';
import { MutationGateService } from '@/core/mutation-gate/mutation-gate.service';
import { PathGuardService } from '@/core/path-guard/path-guard.service';
import { PluginCatalogRegistry } from '@/core/plugins/plugin-catalog.registry';
import { RuntimeConfigService } from '@/core/runtime-config/runtime-config.service';
import {
  DRIVE_DETECTOR,
  type IDriveDetector,
} from '@/platform/interfaces/drive-detector.interface';
import type {
  IPluginSettingsStore,
  PluginsOverrides,
} from '@/settings/interfaces/plugin-settings-store.interface';
import type {
  ISettingDiffItem,
  ISettingsExportResponse,
  ISettingsPreviewResponse,
  ISettingsRisk,
  ISettingsSnapshot,
  SettingsResetScope,
} from '@/settings/interfaces/settings.types';
import {
  assessSettingsRisk,
  assertValidPreferencesPatch,
  buildResetOverrides,
  diffDocuments,
  mergeOverrides,
} from '@/settings/policy/settings-diff-risk';
import { assertPluginDirSafe } from '@/settings/policy/settings-path-validator';
import {
  createSettingsFs,
  SETTINGS_FS,
  type ISettingsFs,
} from '@/settings/storage/settings-fs';
import { SettingsStore } from '@/settings/storage/settings-store';

export const SETTINGS_PROCESS_ENV = Symbol('SETTINGS_PROCESS_ENV');

const PREVIEW_TTL_MS = 10 * 60 * 1000;
const MAX_STORED_PREVIEWS = 20;
const MAX_IMPORT_JSON_BYTES = 256 * 1024;
const AVAILABLE_DRIVES_CACHE_TTL_MS = 30_000;

interface IStoredPreview {
  previewId: string;
  action: 'update' | 'import' | 'reset';
  baseHash: string;
  targetOverrides: ISettingsOverrides;
  targetDocument: ISettingsDocument;
  changes: ISettingDiffItem[];
  clearsScanCache: boolean;
  risk: ISettingsRisk;
  expiresAtMs: number;
}

const hashJson = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

@Injectable()
export class SettingsService implements OnModuleDestroy, IPluginSettingsStore {
  private readonly logger = new Logger(SettingsService.name);
  private readonly platform = toPathPlatform();
  private readonly previews = new TtlPreviewStore<IStoredPreview>(
    MAX_STORED_PREVIEWS,
  );
  private readonly store: SettingsStore;
  private cachedDrives: { drives: string[]; fetchedAtMs: number } | null = null;
  private drivesInFlight: Promise<string[]> | null = null;

  constructor(
    private readonly appPaths: AppPathsService,
    private readonly runtimeConfig: RuntimeConfigService,
    private readonly pathGuard: PathGuardService,
    private readonly auditLog: AuditLogService,
    private readonly gate: MutationGateService,
    private readonly events: DomainEventsService,
    @Optional()
    private readonly pluginCatalogRegistry: PluginCatalogRegistry = new PluginCatalogRegistry(),
    @Optional()
    @Inject(DRIVE_DETECTOR)
    private readonly driveDetector?: IDriveDetector,
    @Optional()
    @Inject(SETTINGS_PROCESS_ENV)
    injectedEnv?: Readonly<Record<string, string | undefined>>,
    @Optional()
    configService?: ConfigService,
    @Optional()
    @Inject(SETTINGS_FS)
    private readonly fs: ISettingsFs = createSettingsFs(),
  ) {
    this.store = new SettingsStore(
      appPaths,
      runtimeConfig,
      fs,
      this.platform,
      this.logger,
      injectedEnv,
      configService,
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.store.drainPendingWrites();
  }

  async getSnapshot(): Promise<ISettingsSnapshot> {
    return this.buildSnapshot({ reuseCachedDrives: false });
  }

  async getPluginsSettings(): Promise<IPluginsSettings> {
    const { document } = await this.store.readCurrentState();
    return document.plugins;
  }

  async updatePluginsOverrides(
    mutator: (current: PluginsOverrides) => PluginsOverrides,
  ): Promise<IPluginsSettings> {
    return this.store.enqueueWrite(async () => {
      const latest = await this.store.readCurrentState();
      const nextPlugins = mutator(
        latest.overrides.plugins
          ? structuredClone(latest.overrides.plugins)
          : {},
      );
      const nextOverrides: ISettingsOverrides = {
        ...latest.overrides,
        schemaVersion: SETTINGS_SCHEMA_VERSION,
        plugins: nextPlugins,
      };
      await this.store.writeOverridesAtomic(nextOverrides);
      return this.store.materializeDocument(nextOverrides).plugins;
    });
  }

  async exportSettings(): Promise<ISettingsExportResponse> {
    const { document } = await this.store.readCurrentState();
    return {
      exportedAt: new Date().toISOString(),
      document: structuredClone(document),
    };
  }

  async updatePreferences(
    patch: Record<string, unknown>,
  ): Promise<ISettingsSnapshot> {
    const parsedPatch = assertValidPreferencesPatch(patch, this.platform);
    const operationId = randomUUID();
    const touchedSections = Object.keys(parsedPatch).filter(
      (key) => key !== 'schemaVersion',
    );
    const auditTargets =
      touchedSections.length > 0
        ? touchedSections
        : [this.appPaths.settingsFilePath];

    await this.withMutationGate(() =>
      this.store.enqueueWrite(async () => {
        const { overrides } = await this.store.readCurrentState();
        const merged = mergeOverrides(overrides, parsedPatch);
        try {
          parseStructuredSettingsOverrides(merged, { platform: this.platform });
        } catch (error) {
          throw new ValidationException((error as Error).message);
        }
        await this.runAuditedMutation(
          {
            operation: 'settings.preferences',
            operationId,
            targets: auditTargets,
            method: 'preferences',
            risk: { level: 'low', codes: [] },
          },
          () => this.store.writeOverridesAtomic(merged),
        );
      }),
    );

    return this.buildSnapshot({ reuseCachedDrives: true });
  }

  async previewUpdate(
    patch: Record<string, unknown>,
  ): Promise<ISettingsPreviewResponse> {
    let parsedPatch: ISettingsOverrides;
    try {
      parsedPatch = parseStructuredSettingsOverrides(
        { schemaVersion: SETTINGS_SCHEMA_VERSION, ...patch },
        { platform: this.platform },
      );
    } catch (error) {
      throw new ValidationException((error as Error).message);
    }

    await assertPluginDirSafe(
      parsedPatch.plugins?.directory ?? null,
      this.pathGuard,
      this.fs,
    );
    const current = await this.store.readCurrentState();
    const targetOverrides = mergeOverrides(current.overrides, parsedPatch);
    const targetDocument = this.store.materializeDocument(targetOverrides);
    return this.createAndStorePreview(
      'update',
      current.document,
      targetOverrides,
      targetDocument,
    );
  }

  async previewImport(rawImport: unknown): Promise<ISettingsPreviewResponse> {
    if (
      typeof rawImport !== 'object' ||
      rawImport === null ||
      Array.isArray(rawImport)
    ) {
      throw new ValidationException('Imported settings must be a JSON object');
    }
    if (
      Buffer.byteLength(JSON.stringify(rawImport), 'utf8') >
      MAX_IMPORT_JSON_BYTES
    ) {
      throw new ValidationException(
        `Imported settings exceed ${MAX_IMPORT_JSON_BYTES} bytes`,
      );
    }

    let targetOverrides: ISettingsOverrides;
    try {
      const record = rawImport as Record<string, unknown>;
      targetOverrides =
        'schemaVersion' in record
          ? parseStructuredSettingsOverrides(record, {
              platform: this.platform,
            })
          : migrateLegacyFlatSettings(record, { platform: this.platform });
    } catch (error) {
      throw new ValidationException((error as Error).message);
    }

    await assertPluginDirSafe(
      targetOverrides.plugins?.directory ?? null,
      this.pathGuard,
      this.fs,
    );
    const current = await this.store.readCurrentState();
    const targetDocument = this.store.materializeDocument(targetOverrides);
    return this.createAndStorePreview(
      'import',
      current.document,
      targetOverrides,
      targetDocument,
    );
  }

  async previewReset(
    scope: SettingsResetScope,
  ): Promise<ISettingsPreviewResponse> {
    const current = await this.store.readCurrentState();
    const nextOverrides = buildResetOverrides(current.overrides, scope);
    const targetDocument = this.store.materializeDocument(nextOverrides);
    return this.createAndStorePreview(
      'reset',
      current.document,
      nextOverrides,
      targetDocument,
      scope,
    );
  }

  async executePreviewedAction(
    expectedAction: 'update' | 'import' | 'reset',
    input: {
      previewId: string;
      confirm: boolean;
      acknowledgedRisks?: string[];
    },
  ): Promise<ISettingsSnapshot> {
    if (input.confirm !== true) {
      throw new ValidationException(
        'Explicit confirmation (confirm: true) is required',
      );
    }
    const preview = this.getValidPreview(input.previewId, expectedAction);
    const requiredHighRisks = [
      ...new Set(
        preview.risk.reasons
          .filter((reason) => reason.level === 'high')
          .map((reason) => reason.code),
      ),
    ];
    const ackSet = new Set(input.acknowledgedRisks ?? []);
    const missingAcks = requiredHighRisks.filter((code) => !ackSet.has(code));
    if (missingAcks.length > 0) {
      throw new ValidationException(
        `High-risk changes must be acknowledged: ${missingAcks.join(', ')}`,
      );
    }

    await assertPluginDirSafe(
      preview.targetOverrides.plugins?.directory ?? null,
      this.pathGuard,
      this.fs,
    );

    await this.withMutationGate(async () => {
      const operation = `settings.${expectedAction}`;
      const targets =
        preview.changes.length > 0
          ? preview.changes.map((c) => c.path)
          : [this.appPaths.settingsFilePath];

      await this.store.enqueueWrite(async () => {
        const latest = await this.store.readCurrentState();
        if (hashJson(latest.document) !== preview.baseHash) {
          throw new ConflictException(
            'Settings changed after preview; please preview again',
          );
        }

        // Consume the preview token once preconditions pass and we write intent.
        this.previews.delete(preview.previewId);

        await this.runAuditedMutation(
          {
            operation,
            operationId: preview.previewId,
            targets,
            method: expectedAction,
            risk: {
              level: preview.risk.level,
              codes: preview.risk.reasons.map((r) => r.code),
            },
          },
          async () => {
            await this.store.writeOverridesAtomic(preview.targetOverrides);
            await this.applyRuntimeSideEffects(
              latest.document,
              preview.targetDocument,
            );
            if (expectedAction === 'reset' && preview.targetOverrides.plugins) {
              await this.events.emitAsync('settings.plugins-reset', {
                plugins: preview.targetDocument.plugins,
              });
            }
          },
        );
      });
    });

    return this.getSnapshot();
  }

  private async buildSnapshot(options?: {
    reuseCachedDrives?: boolean;
  }): Promise<ISettingsSnapshot> {
    const { document, sources } = await this.store.readCurrentState();
    const [plugins, availableDrives] = await Promise.all([
      this.pluginCatalogRegistry.discover(
        document.plugins,
        this.appPaths.pluginsDir,
      ),
      this.resolveAvailableDrives({
        forceRefresh: !(options?.reuseCachedDrives ?? false),
      }),
    ]);
    return {
      document,
      sources,
      restartRequiredFields: this.store.computeRestartRequiredFields(
        document.server,
      ),
      availableDrives,
      systemPaths: {
        settingsFilePath: this.appPaths.settingsFilePath,
        dataDir: this.appPaths.dataDir,
        logsDir: this.appPaths.logsDir,
        cacheDir: this.appPaths.cacheDir,
        pluginsDir: this.appPaths.pluginsDir,
        auditLogFilePath: this.appPaths.auditLogFilePath,
        appInstallDir: this.appPaths.appInstallDir,
        sourceCheckoutDir: this.appPaths.sourceCheckoutDir,
        platform: process.platform,
        nodeVersion: process.versions.node,
      },
      plugins,
      corruptBackupPath: this.store.getCorruptBackupPath(),
    };
  }

  private async resolveAvailableDrives(options?: {
    forceRefresh?: boolean;
  }): Promise<string[]> {
    if (!this.driveDetector) {
      return [];
    }
    if (
      !options?.forceRefresh &&
      this.cachedDrives &&
      Date.now() - this.cachedDrives.fetchedAtMs < AVAILABLE_DRIVES_CACHE_TTL_MS
    ) {
      return [...this.cachedDrives.drives];
    }
    if (this.drivesInFlight) {
      return [...(await this.drivesInFlight)];
    }

    const detector = this.driveDetector;
    const probePromise = (async (): Promise<string[]> => {
      try {
        const list = await detector.listFixedDrives();
        const cloned = [...list];
        this.cachedDrives = { drives: cloned, fetchedAtMs: Date.now() };
        return [...cloned];
      } catch (error) {
        this.logger.warn(
          'Could not detect fixed drives for settings snapshot',
          error,
        );
        return this.cachedDrives ? [...this.cachedDrives.drives] : [];
      }
    })();

    this.drivesInFlight = probePromise;
    try {
      return [...(await probePromise)];
    } finally {
      if (this.drivesInFlight === probePromise) {
        this.drivesInFlight = null;
      }
    }
  }

  private createAndStorePreview(
    action: 'update' | 'import' | 'reset',
    currentDoc: ISettingsDocument,
    targetOverrides: ISettingsOverrides,
    targetDocument: ISettingsDocument,
    resetScope?: SettingsResetScope,
  ): ISettingsPreviewResponse {
    const changes = diffDocuments(currentDoc, targetDocument);
    const hotReloadFields = changes
      .filter((c) => c.effect === 'hot-reload')
      .map((c) => c.path);
    const restartRequiredFields = changes
      .filter((c) => c.effect === 'restart-required')
      .map((c) => c.path);
    const clearsScanCache =
      currentDoc.runtime.scanRootPaths !==
        targetDocument.runtime.scanRootPaths ||
      currentDoc.runtime.maxScanDepth !== targetDocument.runtime.maxScanDepth;

    const risk = assessSettingsRisk(
      action,
      currentDoc,
      targetDocument,
      changes,
      this.platform,
      resetScope,
    );

    const previewId = randomUUID();
    const expiresAtMs = Date.now() + PREVIEW_TTL_MS;
    this.previews.set(previewId, {
      previewId,
      action,
      baseHash: hashJson(currentDoc),
      targetOverrides: structuredClone(targetOverrides),
      targetDocument: structuredClone(targetDocument),
      changes,
      clearsScanCache,
      risk,
      expiresAtMs,
    });

    return {
      previewId,
      action,
      expiresAt: new Date(expiresAtMs).toISOString(),
      changes,
      hotReloadFields,
      restartRequiredFields,
      clearsScanCache,
      risk,
      targetDocument,
      targetOverrides,
    };
  }

  private getValidPreview(
    previewId: string,
    expectedAction: 'update' | 'import' | 'reset',
  ): IStoredPreview {
    const preview = this.previews.peekExpired(previewId);
    if (preview === 'missing') {
      throw new NotFoundException('Settings preview', previewId);
    }
    if (preview === 'expired') {
      throw new ValidationException(
        'Settings preview expired; generate a new preview',
      );
    }
    if (preview.action !== expectedAction) {
      throw new NotFoundException('Settings preview', previewId);
    }
    return preview;
  }

  private async withMutationGate<T>(task: () => Promise<T>): Promise<T> {
    const token = this.gate.tryEnter();
    if (!token) {
      throw new ConflictException(
        'A file operation or command run is already in progress',
      );
    }
    try {
      if (this.gate.hasActiveReaders()) {
        throw new ConflictException(
          'Cannot apply settings while a scan, disk measurement, file preview, or project analysis is running',
        );
      }
      return await task();
    } finally {
      this.gate.leave(token);
    }
  }

  private async runAuditedMutation<T>(
    meta: {
      operation: string;
      operationId: string;
      targets: string[];
      method: string;
      risk: { level: 'low' | 'medium' | 'high'; codes: string[] };
    },
    task: () => Promise<T>,
  ): Promise<T> {
    await this.auditLog.append({
      operation: meta.operation,
      operationId: meta.operationId,
      phase: 'intent',
      targets: meta.targets,
      method: meta.method,
      risk: meta.risk,
      result: 'pending',
      errorCode: null,
    });
    try {
      const value = await task();
      await this.auditLog.append({
        operation: meta.operation,
        operationId: meta.operationId,
        phase: 'result',
        targets: meta.targets,
        method: meta.method,
        risk: meta.risk,
        result: 'completed',
        errorCode: null,
      });
      return value;
    } catch (error) {
      try {
        await this.auditLog.append({
          operation: meta.operation,
          operationId: meta.operationId,
          phase: 'result',
          targets: meta.targets,
          method: meta.method,
          risk: meta.risk,
          result: 'failed',
          errorCode:
            error instanceof Error ? error.name : 'INTERNAL_SERVER_ERROR',
        });
      } catch (auditErr) {
        this.logger.warn('Failed to append failure audit record', auditErr);
      }
      throw error;
    }
  }

  private async applyRuntimeSideEffects(
    prevDoc: ISettingsDocument,
    nextDoc: ISettingsDocument,
  ): Promise<void> {
    const liveRuntime = this.runtimeConfig.getRuntimeSnapshot();
    this.runtimeConfig.applyRuntimeUpdate(nextDoc.runtime);
    this.runtimeConfig.applyEndpointsUpdate(nextDoc.endpoints);

    if (
      prevDoc.runtime.scanRootPaths !== nextDoc.runtime.scanRootPaths ||
      liveRuntime.scanRootPaths !== nextDoc.runtime.scanRootPaths
    ) {
      this.pathGuard.reloadScanRoots(nextDoc.runtime.scanRootPaths);
    }

    if (
      prevDoc.runtime.scanRootPaths !== nextDoc.runtime.scanRootPaths ||
      liveRuntime.scanRootPaths !== nextDoc.runtime.scanRootPaths ||
      prevDoc.runtime.maxScanDepth !== nextDoc.runtime.maxScanDepth ||
      liveRuntime.maxScanDepth !== nextDoc.runtime.maxScanDepth
    ) {
      await this.events.emitAsync('settings.scan-scope-changed', {});
    }
  }
}
