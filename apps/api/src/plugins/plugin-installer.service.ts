import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import {
  ConflictException,
  NotFoundException,
  ValidationException,
} from '@/common/exceptions/app.exception';
import {
  isSameOrInside,
  toComparable,
  toPathPlatform,
} from '@/common/utils/path.util';
import {
  EXTERNAL_ENDPOINTS,
  type IExternalEndpoints,
} from '@/config/external-endpoints';
import type { IPluginsSettings } from '@/config/settings-schema';
import { AppPathsService } from '@/core/app-paths/app-paths.service';
import {
  isDataDirWriteError,
  wrapDataDirWriteError,
} from '@/core/app-paths/app-paths.util';
import { AuditLogService } from '@/core/audit-log/audit-log.service';
import { MutationGateService } from '@/core/mutation-gate/mutation-gate.service';
import { PathGuardService } from '@/core/path-guard/path-guard.service';
import {
  PLUGIN_ID_REGEX,
  type IPluginManifest,
} from '@/core/plugins/plugin-catalog.types';
import { RuntimeConfigService } from '@/core/runtime-config/runtime-config.service';
import type {
  IPluginInstallPreviewResponse,
  IPluginRisk,
  IPluginRiskReason,
  IPluginUninstallPreviewResponse,
} from '@/plugins/interfaces/plugins.types';
import {
  defaultPluginDnsLookup,
  downloadRemotePluginBytes,
  isForbiddenIpAddress,
  PLUGIN_INSTALLER_DNS_LOOKUP,
  resolvePluginDownloadTarget,
  validateAndPinRemoteUrl,
  type DnsLookupFn,
} from '@/plugins/network/plugin-remote-fetcher';
import { PluginRegistryService } from '@/plugins/plugin-registry.service';
import {
  DEFAULT_WALLPAPER_PLUGIN_ID,
  ensurePreinstalledWallpaperPlugin,
} from '@/plugins/preinstalled-wallpaper';
import { MAX_PLUGIN_ARCHIVE_BYTES } from '@/plugins/safe-archive.util';
import {
  hasMatchingMediaMagic,
  readSafePluginAssetBytes,
  saveWallpaperMediaFile,
} from '@/plugins/storage/plugin-media';
import {
  commitStagedPluginInstall,
  extractAndValidatePluginPackage,
  removePluginDirectorySafely,
  sweepStalePreviewDirs,
  writeStagedPreviewFiles,
  type IStoredPluginPreview,
} from '@/plugins/storage/plugin-staging';

export {
  defaultPluginDnsLookup,
  hasMatchingMediaMagic,
  isForbiddenIpAddress,
  PLUGIN_INSTALLER_DNS_LOOKUP,
  readSafePluginAssetBytes,
  type DnsLookupFn,
};

const PREVIEW_TTL_MS = 10 * 60 * 1000;
const MAX_STORED_PREVIEWS = 20;

@Injectable()
export class PluginInstallerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PluginInstallerService.name);
  private readonly platform = toPathPlatform();
  private readonly previews = new Map<string, IStoredPluginPreview>();

  constructor(
    private readonly registry: PluginRegistryService,
    private readonly pathGuard: PathGuardService,
    private readonly auditLog: AuditLogService,
    private readonly gate: MutationGateService,
    @Optional() private readonly appPaths?: AppPathsService,
    @Optional() private readonly runtimeConfig?: RuntimeConfigService,
    @Optional()
    @Inject(PLUGIN_INSTALLER_DNS_LOOKUP)
    private readonly lookupImpl: DnsLookupFn = defaultPluginDnsLookup,
  ) {}

  async onModuleInit(): Promise<void> {
    await sweepStalePreviewDirs(this.appPaths?.cacheDir, this.logger);
  }

  async onModuleDestroy(): Promise<void> {
    const stagedDirs: string[] = [];
    for (const item of this.previews.values()) {
      if (item.kind === 'install') {
        stagedDirs.push(item.stagedDir);
      }
    }
    this.previews.clear();
    await Promise.all(
      stagedDirs.map((dir) =>
        rm(dir, { recursive: true, force: true }).catch(() => undefined),
      ),
    );
  }

  async ensurePreinstalled(pluginsSettings: IPluginsSettings): Promise<void> {
    if (pluginsSettings.directory !== null) return;
    const pluginsDir = this.registry.resolvePluginsDir(pluginsSettings);
    try {
      await ensurePreinstalledWallpaperPlugin(
        pluginsDir,
        pluginsSettings.removedPreinstalled ?? [],
      );
    } catch (error) {
      if (isDataDirWriteError(error)) {
        const dataDir =
          'getDataDir' in this.registry &&
          typeof this.registry.getDataDir === 'function'
            ? this.registry.getDataDir()
            : pluginsDir;
        throw wrapDataDirWriteError(dataDir, pluginsDir, error);
      }
      throw error;
    }
  }

  async assertSafeRemoteUrl(
    rawUrl: string,
    trustedRegistries: readonly string[],
  ): Promise<URL> {
    const validated = await validateAndPinRemoteUrl(
      rawUrl,
      trustedRegistries,
      this.lookupImpl,
    );
    return validated.url;
  }

  async previewInstallFromFile(
    pluginsSettings: IPluginsSettings,
    fileName: string,
    buffer: Buffer,
  ): Promise<IPluginInstallPreviewResponse> {
    this.assertCanModifyPlugins(pluginsSettings);
    if (typeof buffer !== 'object' || !Buffer.isBuffer(buffer)) {
      throw new ValidationException('Plugin file payload must be a Buffer');
    }
    if (buffer.length === 0) {
      throw new ValidationException('Plugin file payload cannot be empty');
    }
    if (buffer.length > MAX_PLUGIN_ARCHIVE_BYTES) {
      throw new ValidationException(
        `Plugin package exceeds ${MAX_PLUGIN_ARCHIVE_BYTES} bytes`,
      );
    }
    const safeName = basename(fileName.trim() || 'plugin.zip');
    return this.stagePackagePreview(
      pluginsSettings,
      safeName,
      buffer,
      'file',
      safeName,
      null,
    );
  }

  async previewInstallFromUrl(
    pluginsSettings: IPluginsSettings,
    rawInput: string,
  ): Promise<IPluginInstallPreviewResponse> {
    this.assertCanModifyPlugins(pluginsSettings);
    const trimmed = rawInput.trim();
    if (!trimmed) {
      throw new ValidationException('Plugin URL or package reference is empty');
    }

    const endpoints = this.currentEndpoints();
    const { downloadUrl, fallbackName } = await resolvePluginDownloadTarget(
      pluginsSettings.trustedRegistries,
      trimmed,
      endpoints,
      this.lookupImpl,
    );
    const { buffer, finalFileName } = await downloadRemotePluginBytes(
      downloadUrl,
      pluginsSettings.trustedRegistries,
      fallbackName,
      endpoints,
      this.lookupImpl,
    );

    return this.stagePackagePreview(
      pluginsSettings,
      finalFileName,
      buffer,
      'url',
      trimmed,
      downloadUrl,
    );
  }

  async executeInstall(
    pluginsSettings: IPluginsSettings,
    input: {
      previewId: string;
      confirm: boolean;
      acknowledgedRisks?: string[];
    },
    onAfterInstall: (
      manifest: IPluginManifest,
      wasPreinstalledRemoved: boolean,
    ) => Promise<void>,
  ): Promise<{ pluginId: string }> {
    if (input.confirm !== true) {
      throw new ValidationException(
        'Explicit confirmation (confirm: true) is required',
      );
    }
    const preview = await this.getValidPreview(input.previewId, 'install');
    this.assertHighRiskAck(preview.risk, input.acknowledgedRisks);
    this.assertCanModifyPlugins(pluginsSettings);
    this.assertNoActiveReaders();

    const token = this.gate.tryEnter();
    if (!token) {
      throw new ConflictException(
        'A file operation or command run is already in progress',
      );
    }

    const operationId = preview.previewId;
    const targets = [
      preview.manifest.id,
      ...(preview.sourceUrl ? [preview.sourceUrl] : []),
    ];

    try {
      this.previews.delete(preview.previewId);
      await this.auditLog.append({
        operation: 'plugins.install',
        operationId,
        phase: 'intent',
        targets,
        method: preview.sourceKind,
        risk: {
          level: preview.risk.level,
          codes: preview.risk.reasons.map((r) => r.code),
        },
        result: 'pending',
        errorCode: null,
      });

      const pluginsDir = await this.resolveSafePluginsRoot(pluginsSettings);
      try {
        await commitStagedPluginInstall({
          pluginsDir,
          preview,
          platform: this.platform,
          dataDirHint: this.appPaths?.dataDir,
          logger: this.logger,
          onAfterInstall,
        });
        await this.auditLog.append({
          operation: 'plugins.install',
          operationId,
          phase: 'result',
          targets,
          method: preview.sourceKind,
          risk: {
            level: preview.risk.level,
            codes: preview.risk.reasons.map((r) => r.code),
          },
          result: 'completed',
          errorCode: null,
        });
      } catch (error) {
        await this.auditLog
          .append({
            operation: 'plugins.install',
            operationId,
            phase: 'result',
            targets,
            method: preview.sourceKind,
            risk: {
              level: preview.risk.level,
              codes: preview.risk.reasons.map((r) => r.code),
            },
            result: 'failed',
            errorCode: error instanceof Error ? error.name : 'INSTALL_ERROR',
          })
          .catch((e) =>
            this.logger.warn('Failed to write plugin install audit log', e),
          );
        throw error;
      }

      return { pluginId: preview.manifest.id };
    } finally {
      await rm(preview.stagedDir, { recursive: true, force: true }).catch(
        () => undefined,
      );
      this.gate.leave(token);
    }
  }

  async previewUninstall(
    pluginsSettings: IPluginsSettings,
    pluginId: string,
  ): Promise<IPluginUninstallPreviewResponse> {
    if (!PLUGIN_ID_REGEX.test(pluginId)) {
      throw new ValidationException(`Invalid plugin id "${pluginId}"`);
    }
    const catalog = await this.registry.discover(pluginsSettings);
    const plugin = catalog.discovered.find((item) => item.id === pluginId);
    if (!plugin) {
      throw new NotFoundException('Plugin', pluginId);
    }

    const pluginsDir = await this.resolveSafePluginsRoot(pluginsSettings);
    const pluginFolder = await this.findFolderRealByPluginId(
      pluginsDir,
      plugin.manifestPath,
      pluginId,
    );

    const reasons: IPluginRiskReason[] = [
      {
        code: 'PLUGIN_UNINSTALL',
        level: 'medium',
        message: `Removes installed plugin "${plugin.name}" (${plugin.id}) from the plugins directory.`,
      },
    ];

    await this.prunePreviews();
    const previewId = randomUUID();
    const expiresAtMs = Date.now() + PREVIEW_TTL_MS;
    const risk: IPluginRisk = { level: 'medium', reasons };

    this.previews.set(previewId, {
      kind: 'uninstall',
      previewId,
      pluginId: plugin.id,
      pluginName: plugin.name,
      preinstalled: plugin.preinstalled,
      targetDir: pluginFolder,
      risk,
      expiresAtMs,
    });

    return {
      previewId,
      action: 'uninstall',
      expiresAt: new Date(expiresAtMs).toISOString(),
      pluginId: plugin.id,
      pluginName: plugin.name,
      preinstalled: plugin.preinstalled,
      targetDir: pluginFolder,
      risk,
    };
  }

  async executeUninstall(
    pluginsSettings: IPluginsSettings,
    input: { previewId: string; confirm: boolean },
    onAfterUninstall: (
      pluginId: string,
      wasPreinstalled: boolean,
    ) => Promise<void>,
  ): Promise<void> {
    if (input.confirm !== true) {
      throw new ValidationException(
        'Explicit confirmation (confirm: true) is required',
      );
    }
    const preview = await this.getValidPreview(input.previewId, 'uninstall');
    this.assertNoActiveReaders();
    const token = this.gate.tryEnter();
    if (!token) {
      throw new ConflictException(
        'A file operation or command run is already in progress',
      );
    }

    const targets = [preview.pluginId, preview.targetDir];
    try {
      this.previews.delete(preview.previewId);
      await this.auditLog.append({
        operation: 'plugins.uninstall',
        operationId: preview.previewId,
        phase: 'intent',
        targets,
        method: 'uninstall',
        risk: {
          level: preview.risk.level,
          codes: preview.risk.reasons.map((r) => r.code),
        },
        result: 'pending',
        errorCode: null,
      });

      try {
        const pluginsDir = await this.resolveSafePluginsRoot(pluginsSettings);
        await removePluginDirectorySafely(
          pluginsDir,
          preview.targetDir,
          this.platform,
        );
        await onAfterUninstall(
          preview.pluginId,
          preview.preinstalled ||
            preview.pluginId === DEFAULT_WALLPAPER_PLUGIN_ID,
        );

        await this.auditLog.append({
          operation: 'plugins.uninstall',
          operationId: preview.previewId,
          phase: 'result',
          targets,
          method: 'uninstall',
          risk: {
            level: preview.risk.level,
            codes: preview.risk.reasons.map((r) => r.code),
          },
          result: 'completed',
          errorCode: null,
        });
      } catch (error) {
        await this.auditLog
          .append({
            operation: 'plugins.uninstall',
            operationId: preview.previewId,
            phase: 'result',
            targets,
            method: 'uninstall',
            risk: {
              level: preview.risk.level,
              codes: preview.risk.reasons.map((r) => r.code),
            },
            result: 'failed',
            errorCode: error instanceof Error ? error.name : 'UNINSTALL_ERROR',
          })
          .catch((e) =>
            this.logger.warn('Failed to write plugin uninstall audit log', e),
          );
        throw error;
      }
    } finally {
      this.gate.leave(token);
    }
  }

  async saveWallpaperMedia(
    pluginsSettings: IPluginsSettings,
    fileName: string,
    buffer: Buffer,
  ): Promise<{ assetPath: string; mediaType: 'image' | 'video' }> {
    const pluginsDir = await this.resolveSafePluginsRoot(pluginsSettings);
    return saveWallpaperMediaFile(pluginsDir, fileName, buffer);
  }

  private currentEndpoints(): IExternalEndpoints {
    return this.runtimeConfig?.getExternalEndpoints() ?? EXTERNAL_ENDPOINTS;
  }

  private getPreviewCacheRoot(): string {
    return this.appPaths?.cacheDir
      ? join(this.appPaths.cacheDir, 'plugin-previews')
      : join(tmpdir(), 'pkgsteward-plugin-previews');
  }

  private assertNoActiveReaders(): void {
    if (this.gate.hasActiveReaders()) {
      throw new ConflictException(
        'Cannot modify plugins while a scan, disk measurement, file preview, or project analysis is running',
      );
    }
  }

  private assertCanModifyPlugins(pluginsSettings: IPluginsSettings): void {
    if (!pluginsSettings.enabled || !pluginsSettings.allowLocalPlugins) {
      throw new ValidationException(
        'Plugins and local plugin packages must be enabled before installing',
      );
    }
  }

  private async resolveSafePluginsRoot(
    pluginsSettings: IPluginsSettings,
  ): Promise<string> {
    const pluginsDir = this.registry.resolvePluginsDir(pluginsSettings);
    if (
      pluginsSettings.directory !== null &&
      (await this.pathGuard.findDenyReason(pluginsDir)) !== null
    ) {
      throw new ValidationException(
        'Plugins directory points inside a protected location',
      );
    }
    await mkdir(pluginsDir, { recursive: true });
    const dirStat = await lstat(pluginsDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      throw new ValidationException(
        'Plugins directory must be a non-symlink directory',
      );
    }
    const real = await realpath(pluginsDir);
    if (
      pluginsSettings.directory !== null &&
      (await this.pathGuard.findDenyReason(real)) !== null
    ) {
      throw new ValidationException(
        'Plugins directory resolves inside a protected location',
      );
    }
    return real;
  }

  private async findFolderRealByPluginId(
    pluginsReal: string,
    manifestPath: string,
    pluginId: string,
  ): Promise<string> {
    const parentCandidate = join(manifestPath, '..');
    const folderReal = await realpath(parentCandidate);
    const folderComparable = toComparable(folderReal, this.platform);
    const pluginsComparable = toComparable(pluginsReal, this.platform);
    if (
      folderComparable === pluginsComparable ||
      !isSameOrInside(folderComparable, pluginsComparable, this.platform)
    ) {
      throw new ValidationException(
        `Plugin folder for "${pluginId}" is outside plugins root`,
      );
    }
    return folderReal;
  }

  private async stagePackagePreview(
    pluginsSettings: IPluginsSettings,
    fileName: string,
    buffer: Buffer,
    sourceKind: 'file' | 'url',
    sourceLabel: string,
    sourceUrl: string | null,
  ): Promise<IPluginInstallPreviewResponse> {
    const catalog = await this.registry.discover(pluginsSettings);
    const discoveredIds = new Set(catalog.discovered.map((item) => item.id));
    const parsed = extractAndValidatePluginPackage(
      fileName,
      buffer,
      sourceKind,
      sourceLabel,
      discoveredIds,
    );

    await this.prunePreviews();
    const previewId = randomUUID();
    const expiresAtMs = Date.now() + PREVIEW_TTL_MS;
    const stagedDir = join(this.getPreviewCacheRoot(), previewId);
    const fileRelativePaths = parsed.files.map((file) => file.relativePath);

    await writeStagedPreviewFiles(
      stagedDir,
      parsed.files,
      this.platform,
      this.appPaths?.dataDir,
    );

    this.previews.set(previewId, {
      kind: 'install',
      previewId,
      sourceKind,
      sourceLabel,
      sourceUrl,
      manifest: parsed.manifest,
      format: parsed.chosenFormat,
      stagedDir,
      fileRelativePaths,
      totalBytes: parsed.totalBytes,
      willOverwrite: parsed.willOverwrite,
      risk: parsed.risk,
      expiresAtMs,
    });

    const entry = parsed.manifest.entry ?? { kind: 'none', file: null };
    return {
      previewId,
      action: 'install',
      expiresAt: new Date(expiresAtMs).toISOString(),
      sourceKind,
      sourceLabel,
      pluginId: parsed.manifest.id,
      pluginName: parsed.manifest.name,
      version: parsed.manifest.version,
      format: parsed.chosenFormat,
      entryKind: entry.kind,
      fileCount: fileRelativePaths.length,
      totalBytes: parsed.totalBytes,
      willOverwrite: parsed.willOverwrite,
      risk: parsed.risk,
    };
  }

  private assertHighRiskAck(risk: IPluginRisk, acks?: string[]): void {
    const required = [
      ...new Set(
        risk.reasons.filter((r) => r.level === 'high').map((r) => r.code),
      ),
    ];
    const ackSet = new Set(acks ?? []);
    const missing = required.filter((code) => !ackSet.has(code));
    if (missing.length > 0) {
      throw new ValidationException(
        `High-risk plugin changes must be acknowledged: ${missing.join(', ')}`,
      );
    }
  }

  private async removeStagedPreviewDir(
    item: IStoredPluginPreview | undefined,
  ): Promise<void> {
    if (item?.kind === 'install') {
      await rm(item.stagedDir, { recursive: true, force: true }).catch(
        () => undefined,
      );
    }
  }

  private async prunePreviews(): Promise<void> {
    const now = Date.now();
    const dirsToRemove: Promise<void>[] = [];
    for (const [id, item] of this.previews) {
      if (item.expiresAtMs <= now) {
        this.previews.delete(id);
        dirsToRemove.push(this.removeStagedPreviewDir(item));
      }
    }
    while (this.previews.size >= MAX_STORED_PREVIEWS) {
      const oldest = this.previews.keys().next().value;
      if (oldest === undefined) break;
      const item = this.previews.get(oldest);
      this.previews.delete(oldest);
      dirsToRemove.push(this.removeStagedPreviewDir(item));
    }
    if (dirsToRemove.length > 0) {
      await Promise.all(dirsToRemove);
    }
  }

  private async getValidPreview<K extends 'install' | 'uninstall'>(
    previewId: string,
    expectedKind: K,
  ): Promise<Extract<IStoredPluginPreview, { kind: K }>> {
    const item = this.previews.get(previewId);
    if (!item || item.kind !== expectedKind) {
      throw new NotFoundException('Plugin action preview', previewId);
    }
    if (item.expiresAtMs <= Date.now()) {
      this.previews.delete(previewId);
      await this.removeStagedPreviewDir(item);
      throw new ValidationException(
        'Plugin preview expired; generate a new preview',
      );
    }
    return item as Extract<IStoredPluginPreview, { kind: K }>;
  }
}
