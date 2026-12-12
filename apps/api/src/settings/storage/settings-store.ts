import type { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import {
  isFullyQualifiedPath,
  isSameOrInside,
  toComparable,
  type PathPlatform,
} from '@/common/utils/path.util';
import {
  readRawSettingsOverrides,
  STARTUP_CORRUPT_SETTINGS_BACKUP_KEY,
} from '@/config/config-loader';
import {
  createDefaultEndpointsSettings,
  EXTERNAL_ENDPOINTS,
  EXTERNAL_ENDPOINTS_ENV_KEYS,
  resolveExternalEndpoints,
  type IEndpointsSettings,
} from '@/config/external-endpoints';
import { AppMode, validateEnv } from '@/config/environment/env.validation';
import {
  applyOverridesToDocument,
  createDefaultSettingsDocument,
  parseStructuredSettingsOverrides,
  SETTINGS_SCHEMA_VERSION,
  type IRuntimeSettings,
  type IServerSettings,
  type ISettingsDocument,
  type ISettingsOverrides,
} from '@/config/settings-schema';
import type { AppPathsService } from '@/core/app-paths/app-paths.service';
import {
  isDataDirWriteError,
  wrapDataDirWriteError,
} from '@/core/app-paths/app-paths.util';
import type { RuntimeConfigService } from '@/core/runtime-config/runtime-config.service';
import type {
  ISettingsSnapshot,
  SettingValueSource,
} from '@/settings/interfaces/settings.types';
import type { ISettingsFs } from '@/settings/storage/settings-fs';

const RUNTIME_ENV_KEYS: Record<keyof IRuntimeSettings, string> = {
  scanRootPaths: 'SCAN_ROOT_PATHS',
  maxScanDepth: 'MAX_SCAN_DEPTH',
  scanTimeoutMs: 'SCAN_TIMEOUT_MS',
  npmCommandTimeoutMs: 'NPM_COMMAND_TIMEOUT_MS',
};

const SERVER_ENV_KEYS: Record<keyof IServerSettings, string> = {
  mode: 'MODE',
  host: 'HOST',
  port: 'PORT',
  globalPrefix: 'GLOBAL_PREFIX',
  version: 'VERSION',
  listOriginCors: 'LIST_ORIGIN_CORS',
  exportSwaggerApiJson: 'EXPORT_SWAGGER_API_JSON',
};

const hasNonBlankEnv = (
  env: Readonly<Record<string, string | undefined>>,
  key: string,
): boolean => typeof env[key] === 'string' && env[key].trim() !== '';

export interface ISettingsStoreState {
  overrides: ISettingsOverrides;
  document: ISettingsDocument;
  sources: ISettingsSnapshot['sources'];
}

/**
 * Persistence store for settings.json overrides, env baseline materialization,
 * serialized write queuing, atomic writes, and corrupt file quarantine.
 */
export class SettingsStore {
  private writePending: Promise<void> = Promise.resolve();
  private corruptBackupPath: string | null = null;

  constructor(
    private readonly appPaths: AppPathsService,
    private readonly runtimeConfig: RuntimeConfigService,
    private readonly fs: ISettingsFs,
    private readonly platform: PathPlatform,
    private readonly logger: Logger,
    private readonly injectedEnv?: Readonly<Record<string, string | undefined>>,
    private readonly configService?: ConfigService,
  ) {
    const startupCorruptBackup =
      this.configService?.get<unknown>(STARTUP_CORRUPT_SETTINGS_BACKUP_KEY) ??
      this.injectedEnv?.[STARTUP_CORRUPT_SETTINGS_BACKUP_KEY];
    if (
      typeof startupCorruptBackup === 'string' &&
      startupCorruptBackup.trim() !== '' &&
      isFullyQualifiedPath(startupCorruptBackup, this.platform) &&
      toComparable(startupCorruptBackup, this.platform) !==
        toComparable(this.appPaths.dataDir, this.platform) &&
      isSameOrInside(
        toComparable(startupCorruptBackup, this.platform),
        toComparable(this.appPaths.dataDir, this.platform),
        this.platform,
      )
    ) {
      this.corruptBackupPath = startupCorruptBackup;
    }
  }

  getCorruptBackupPath(): string | null {
    return this.corruptBackupPath;
  }

  async drainPendingWrites(): Promise<void> {
    await this.writePending.catch(() => undefined);
  }

  enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
    const run = this.writePending.then(task);
    this.writePending = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async readCurrentState(): Promise<ISettingsStoreState> {
    let rawOverrides: ISettingsOverrides | null = null;
    let content: string | null = null;
    try {
      content = await this.fs.readFile(this.appPaths.settingsFilePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }

    if (content !== null) {
      try {
        rawOverrides = readRawSettingsOverrides(
          this.appPaths.settingsFilePath,
          () => content,
          this.platform,
        );
      } catch (error) {
        const backupPath = join(
          this.appPaths.dataDir,
          `settings.json.corrupt.${Date.now()}.bak`,
        );
        try {
          await this.fs.rename(this.appPaths.settingsFilePath, backupPath);
          this.corruptBackupPath = backupPath;
          this.logger.warn(
            `Quarantined corrupt settings file ${this.appPaths.settingsFilePath} to ${backupPath}`,
            error,
          );
        } catch (renameErr) {
          if ((renameErr as NodeJS.ErrnoException).code !== 'ENOENT') {
            this.logger.warn(
              `Could not quarantine corrupt settings file ${this.appPaths.settingsFilePath}`,
              renameErr,
            );
          }
        }
        rawOverrides = null;
      }
    }

    const overrides: ISettingsOverrides = rawOverrides ?? {
      schemaVersion: SETTINGS_SCHEMA_VERSION,
    };
    const document = this.materializeDocument(overrides);
    const sources = this.computeSources(overrides);
    return { overrides, document, sources };
  }

  materializeDocument(overrides: ISettingsOverrides): ISettingsDocument {
    const envBase = this.readEnvBaseline();
    const base = createDefaultSettingsDocument();
    base.runtime = envBase.runtime;
    base.server = envBase.server;
    base.endpoints = envBase.endpoints;
    return applyOverridesToDocument(base, overrides);
  }

  computeRestartRequiredFields(
    effectiveServer: IServerSettings,
  ): (keyof IServerSettings)[] {
    const startup = this.runtimeConfig.getStartupServerConfig();
    const changed: (keyof IServerSettings)[] = [];
    for (const field of Object.keys(startup) as (keyof IServerSettings)[]) {
      if (effectiveServer[field] !== startup[field]) {
        changed.push(field);
      }
    }
    return changed;
  }

  async writeOverridesAtomic(overrides: ISettingsOverrides): Promise<void> {
    const filePath = this.appPaths.settingsFilePath;
    const serialized = `${JSON.stringify(overrides, null, 2)}\n`;
    const tempPath = `${filePath}.${randomUUID()}.tmp`;
    try {
      await this.fs.mkdir(dirname(filePath));
      // Validate round-trip before rename so corrupt JSON never replaces settings.json
      const verifyParsed = parseStructuredSettingsOverrides(
        JSON.parse(serialized),
        { platform: this.platform },
      );
      void verifyParsed;
      await this.fs.writeFile(tempPath, serialized);
      await this.fs.rename(tempPath, filePath);
      this.corruptBackupPath = null;
    } catch (error) {
      if (isDataDirWriteError(error)) {
        throw wrapDataDirWriteError(this.appPaths.dataDir, filePath, error);
      }
      throw error;
    } finally {
      try {
        await this.fs.unlink(tempPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          this.logger.warn(
            `Could not remove temporary settings file ${tempPath}`,
            error,
          );
        }
      }
    }
  }

  private envSource(): Readonly<Record<string, string | undefined>> {
    return (
      this.injectedEnv ?? this.runtimeConfig.getStartupEnvOnly() ?? process.env
    );
  }

  private readEnvBaseline(): {
    runtime: IRuntimeSettings;
    server: IServerSettings;
    endpoints: IEndpointsSettings;
  } {
    const defaults = createDefaultSettingsDocument();
    const sourceEnv = this.envSource();
    const endpointDefaults = createDefaultEndpointsSettings();
    try {
      const envOnly: Record<string, string | undefined> = {};
      for (const envKey of Object.values(RUNTIME_ENV_KEYS)) {
        if (hasNonBlankEnv(sourceEnv, envKey)) {
          envOnly[envKey] = sourceEnv[envKey];
        }
      }
      for (const envKey of Object.values(SERVER_ENV_KEYS)) {
        if (hasNonBlankEnv(sourceEnv, envKey)) {
          envOnly[envKey] = sourceEnv[envKey];
        }
      }
      for (const envKey of Object.values(EXTERNAL_ENDPOINTS_ENV_KEYS)) {
        if (hasNonBlankEnv(sourceEnv, envKey)) {
          envOnly[envKey] = sourceEnv[envKey];
        }
      }
      if (Object.keys(envOnly).length === 0) {
        return {
          runtime: { ...defaults.runtime },
          server: { ...defaults.server },
          endpoints: endpointDefaults,
        };
      }
      const validated = validateEnv(envOnly, this.platform);
      const resolvedEndpoints = resolveExternalEndpoints(envOnly);
      return {
        runtime: {
          scanRootPaths: validated.SCAN_ROOT_PATHS ?? '*',
          maxScanDepth: validated.MAX_SCAN_DEPTH ?? 0,
          scanTimeoutMs: validated.SCAN_TIMEOUT_MS ?? null,
          npmCommandTimeoutMs: validated.NPM_COMMAND_TIMEOUT_MS ?? null,
        },
        server: {
          mode:
            validated.MODE === AppMode.Production
              ? 'production'
              : 'development',
          host:
            validated.HOST === 'localhost' ||
            validated.HOST === '::1' ||
            validated.HOST === '127.0.0.1'
              ? validated.HOST
              : '127.0.0.1',
          port: validated.PORT ?? 24681,
          globalPrefix: validated.GLOBAL_PREFIX ?? 'api',
          version: validated.VERSION ?? '1',
          listOriginCors:
            validated.LIST_ORIGIN_CORS ?? EXTERNAL_ENDPOINTS.defaultCorsOrigin,
          exportSwaggerApiJson: validated.EXPORT_SWAGGER_API_JSON ?? true,
        },
        endpoints: {
          npmRegistryOrigin: resolvedEndpoints.npmRegistryOrigin,
          yarnRegistryOrigin: resolvedEndpoints.yarnRegistryOrigin,
          npmWebHosts: [...resolvedEndpoints.npmWebHosts],
          githubOrigin: resolvedEndpoints.githubOrigin,
          githubCodeloadOrigin: resolvedEndpoints.githubCodeloadOrigin,
          advisoryAllowedHosts: [...resolvedEndpoints.advisoryAllowedHosts],
        },
      };
    } catch {
      return {
        runtime: this.runtimeConfig.getRuntimeSnapshot(),
        server: { ...this.runtimeConfig.getStartupServerConfig() },
        endpoints: endpointDefaults,
      };
    }
  }

  private computeSources(
    overrides: ISettingsOverrides,
  ): ISettingsSnapshot['sources'] {
    const sourceEnv = this.envSource();
    const resolveGroup = <T extends Record<string, string>>(
      envKeys: T,
      sectionOverrides: Record<string, unknown> | undefined,
    ): Record<keyof T, SettingValueSource> => {
      const result = {} as Record<keyof T, SettingValueSource>;
      for (const field of Object.keys(envKeys) as (keyof T)[]) {
        if (sectionOverrides && String(field) in sectionOverrides) {
          result[field] = 'settings';
        } else if (hasNonBlankEnv(sourceEnv, envKeys[field])) {
          result[field] = 'env';
        } else {
          result[field] = 'default';
        }
      }
      return result;
    };

    return {
      runtime: resolveGroup(RUNTIME_ENV_KEYS, overrides.runtime),
      server: resolveGroup(SERVER_ENV_KEYS, overrides.server),
      endpoints: resolveGroup(EXTERNAL_ENDPOINTS_ENV_KEYS, overrides.endpoints),
    };
  }
}
