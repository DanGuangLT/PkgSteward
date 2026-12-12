import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import type { Readable } from 'node:stream';
import {
  ConflictException,
  ValidationException,
} from '@/common/exceptions/app.exception';
import type { PrimitiveConfigValue } from '@/config/settings-schema';
import { AuditLogService } from '@/core/audit-log/audit-log.service';
import { MutationGateService } from '@/core/mutation-gate/mutation-gate.service';
import type {
  IPluginManifest,
  IPluginsCatalog,
} from '@/core/plugins/plugin-catalog.types';
import type {
  IPluginInstallPreviewResponse,
  IPluginSandboxDocumentResponse,
  IPluginUninstallPreviewResponse,
} from '@/plugins/interfaces/plugins.types';
import { PluginInstallerService } from '@/plugins/plugin-installer.service';
import {
  createDefaultPluginRegistryFs,
  PLUGIN_REGISTRY_FS,
  PluginRegistryService,
  type IPluginRegistryFs,
} from '@/plugins/plugin-registry.service';
import {
  DEFAULT_WALLPAPER_PLUGIN_ID,
  ensurePreinstalledWallpaperPlugin,
} from '@/plugins/preinstalled-wallpaper';
import {
  PLUGIN_SETTINGS_STORE,
  type IPluginSettingsStore,
} from '@/settings/interfaces/plugin-settings-store.interface';
import type { ISettingsSnapshot } from '@/settings/interfaces/settings.types';

function extractSchemaDefaults(
  manifest: IPluginManifest,
): Record<string, PrimitiveConfigValue> {
  const defaults: Record<string, PrimitiveConfigValue> = {};
  for (const field of manifest.settingsSchema) {
    if (field.defaultValue !== undefined) {
      defaults[field.key] = field.defaultValue;
    }
  }
  return defaults;
}

@Injectable()
export class PluginsService {
  private readonly logger = new Logger(PluginsService.name);

  constructor(
    @Inject(PLUGIN_SETTINGS_STORE)
    private readonly settingsStore: IPluginSettingsStore,
    private readonly pluginRegistry: PluginRegistryService,
    private readonly pluginInstaller: PluginInstallerService,
    private readonly gate: MutationGateService,
    private readonly auditLog: AuditLogService,
    @Optional()
    @Inject(PLUGIN_REGISTRY_FS)
    private readonly fsAdapter: IPluginRegistryFs = createDefaultPluginRegistryFs(),
  ) {}

  async initializePreinstalledPlugins(): Promise<void> {
    const pluginsSettings = await this.settingsStore.getPluginsSettings();
    await this.pluginInstaller.ensurePreinstalled(pluginsSettings);
  }

  async getPluginsCatalog(): Promise<IPluginsCatalog> {
    const pluginsSettings = await this.settingsStore.getPluginsSettings();
    return this.pluginRegistry.discover(pluginsSettings);
  }

  async previewPluginInstallFromUrl(
    url: string,
  ): Promise<IPluginInstallPreviewResponse> {
    const pluginsSettings = await this.settingsStore.getPluginsSettings();
    return this.pluginInstaller.previewInstallFromUrl(pluginsSettings, url);
  }

  async previewPluginInstallFromFile(
    fileName: string,
    buffer: Buffer,
  ): Promise<IPluginInstallPreviewResponse> {
    const pluginsSettings = await this.settingsStore.getPluginsSettings();
    return this.pluginInstaller.previewInstallFromFile(
      pluginsSettings,
      fileName,
      buffer,
    );
  }

  async executePluginInstall(input: {
    previewId: string;
    confirm: boolean;
    acknowledgedRisks?: string[];
  }): Promise<ISettingsSnapshot> {
    const pluginsSettings = await this.settingsStore.getPluginsSettings();
    await this.pluginInstaller.executeInstall(
      pluginsSettings,
      input,
      async (manifest) => {
        await this.settingsStore.updatePluginsOverrides((currentPlugins) => {
          const existingEntries = currentPlugins.entries ?? {};
          const existingEntry = existingEntries[manifest.id];
          const defaultsFromSchema = extractSchemaDefaults(manifest);
          const mergedConfig: Record<string, PrimitiveConfigValue> = {
            ...defaultsFromSchema,
            ...(existingEntry?.config ?? {}),
          };
          const nextRemoved = (currentPlugins.removedPreinstalled ?? []).filter(
            (id) => id !== manifest.id,
          );
          return {
            ...currentPlugins,
            removedPreinstalled: nextRemoved,
            entries: {
              ...structuredClone(existingEntries),
              [manifest.id]: {
                enabled: true,
                source:
                  existingEntry?.source ??
                  (manifest.id === DEFAULT_WALLPAPER_PLUGIN_ID
                    ? 'builtin'
                    : 'local'),
                config: mergedConfig,
              },
            },
          };
        });
      },
    );
    return this.settingsStore.getSnapshot();
  }

  async previewPluginUninstall(
    pluginId: string,
  ): Promise<IPluginUninstallPreviewResponse> {
    const pluginsSettings = await this.settingsStore.getPluginsSettings();
    return this.pluginInstaller.previewUninstall(pluginsSettings, pluginId);
  }

  async executePluginUninstall(input: {
    previewId: string;
    confirm: boolean;
  }): Promise<ISettingsSnapshot> {
    const pluginsSettings = await this.settingsStore.getPluginsSettings();
    await this.pluginInstaller.executeUninstall(
      pluginsSettings,
      input,
      async (pluginId, wasPreinstalled) => {
        await this.settingsStore.updatePluginsOverrides((currentPlugins) => {
          const nextEntries = currentPlugins.entries
            ? structuredClone(currentPlugins.entries)
            : {};
          delete nextEntries[pluginId];

          const existingRemoved = new Set(
            currentPlugins.removedPreinstalled ?? [],
          );
          if (wasPreinstalled) {
            existingRemoved.add(pluginId);
          }

          return {
            ...currentPlugins,
            removedPreinstalled: [...existingRemoved],
            entries: nextEntries,
          };
        });
      },
    );
    return this.settingsStore.getSnapshot();
  }

  async restoreDefaultPlugins(): Promise<ISettingsSnapshot> {
    const operationId = randomUUID();
    await this.withMutationGate(() =>
      this.runAuditedMutation(
        {
          operation: 'plugins.restore-defaults',
          operationId,
          targets: [DEFAULT_WALLPAPER_PLUGIN_ID],
          method: 'restore-defaults',
          risk: { level: 'low', codes: [] },
        },
        async () => {
          const targetPlugins = await this.settingsStore.updatePluginsOverrides(
            (currentPlugins) => {
              const nextEntries = currentPlugins.entries
                ? structuredClone(currentPlugins.entries)
                : {};
              const existingDefault = nextEntries[DEFAULT_WALLPAPER_PLUGIN_ID];
              nextEntries[DEFAULT_WALLPAPER_PLUGIN_ID] = {
                enabled: true,
                source: existingDefault?.source ?? 'builtin',
                config: existingDefault?.config ?? {},
              };
              const nextRemoved = (
                currentPlugins.removedPreinstalled ?? []
              ).filter((id) => id !== DEFAULT_WALLPAPER_PLUGIN_ID);
              return {
                ...currentPlugins,
                removedPreinstalled: nextRemoved,
                entries: nextEntries,
              };
            },
          );

          await ensurePreinstalledWallpaperPlugin(
            this.pluginRegistry.resolvePluginsDir(targetPlugins),
            targetPlugins.removedPreinstalled,
          );
        },
      ),
    );
    return this.settingsStore.getSnapshot();
  }

  async uploadWallpaperMedia(
    fileName: string,
    buffer: Buffer,
  ): Promise<ISettingsSnapshot> {
    const operationId = randomUUID();
    const targetName = basename(fileName.trim() || 'custom-wallpaper');
    await this.withMutationGate(() =>
      this.runAuditedMutation(
        {
          operation: 'plugins.wallpaper-media',
          operationId,
          targets: [DEFAULT_WALLPAPER_PLUGIN_ID, targetName],
          method: 'upload',
          risk: { level: 'low', codes: [] },
        },
        async () => {
          const pluginsSettings = await this.settingsStore.getPluginsSettings();
          const saved = await this.pluginInstaller.saveWallpaperMedia(
            pluginsSettings,
            fileName,
            buffer,
          );

          await this.settingsStore.updatePluginsOverrides((currentPlugins) => {
            const nextEntries = currentPlugins.entries
              ? structuredClone(currentPlugins.entries)
              : {};
            const existingEntry = nextEntries[DEFAULT_WALLPAPER_PLUGIN_ID];
            nextEntries[DEFAULT_WALLPAPER_PLUGIN_ID] = {
              enabled: true,
              source: 'builtin',
              config: {
                ...(existingEntry?.config ?? {}),
                mode: saved.mediaType,
                mediaSource: 'local',
                mediaAsset: saved.assetPath,
              },
            };
            const nextRemoved = (
              currentPlugins.removedPreinstalled ?? []
            ).filter((id) => id !== DEFAULT_WALLPAPER_PLUGIN_ID);
            return {
              ...currentPlugins,
              removedPreinstalled: nextRemoved,
              entries: nextEntries,
            };
          });
        },
      ),
    );

    return this.settingsStore.getSnapshot();
  }

  async getPluginAsset(
    pluginId: string,
    relativePath: string,
  ): Promise<{ stream: Readable; contentType: string }> {
    const pluginsSettings = await this.settingsStore.getPluginsSettings();
    if (!pluginsSettings.enabled) {
      throw new ValidationException('Plugin subsystem is disabled');
    }
    const resolved = await this.pluginRegistry.resolveSafeAssetPath(
      pluginsSettings,
      pluginId,
      relativePath,
    );
    return {
      stream: this.fsAdapter.createReadStream(resolved.absolutePath),
      contentType: resolved.contentType,
    };
  }

  async getPluginSandboxDocument(
    pluginId: string,
  ): Promise<IPluginSandboxDocumentResponse> {
    const pluginsSettings = await this.settingsStore.getPluginsSettings();
    if (!pluginsSettings.enabled) {
      throw new ValidationException('Plugin subsystem is disabled');
    }
    return this.pluginRegistry.buildSandboxedHtmlDocument(
      pluginsSettings,
      pluginId,
    );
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
          'Cannot modify plugins while a scan, disk measurement, file preview, or project analysis is running',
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
}
