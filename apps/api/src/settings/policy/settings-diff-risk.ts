import { ValidationException } from '@/common/exceptions/app.exception';
import type { PathPlatform } from '@/common/utils/path.util';
import { parseScanRootPaths } from '@/config/environment/scan-roots';
import {
  createDefaultSettingsDocument,
  parseStructuredSettingsOverrides,
  SETTINGS_SCHEMA_VERSION,
  type ISettingsDocument,
  type ISettingsOverrides,
} from '@/config/settings-schema';
import type {
  ISettingDiffItem,
  ISettingsRisk,
  ISettingsRiskReason,
  SettingsResetScope,
} from '@/settings/interfaces/settings.types';

export function assertValidPreferencesPatch(
  patch: Record<string, unknown>,
  platform: PathPlatform,
): ISettingsOverrides {
  for (const key of Object.getOwnPropertyNames(patch)) {
    if (
      !['appearance', 'behavior', 'desktop', 'plugins'].includes(key) ||
      key === '__proto__'
    ) {
      throw new ValidationException(
        `Field "${key}" requires preview and confirmation via POST /settings/preview`,
      );
    }
  }

  if (patch.plugins !== undefined) {
    if (
      typeof patch.plugins !== 'object' ||
      patch.plugins === null ||
      Array.isArray(patch.plugins)
    ) {
      throw new ValidationException('"plugins" must be an object');
    }
    for (const pKey of Object.getOwnPropertyNames(patch.plugins)) {
      if (pKey !== 'enabled' && pKey !== 'entries') {
        throw new ValidationException(
          `Plugin field "plugins.${pKey}" requires preview and confirmation`,
        );
      }
    }
  }

  try {
    return parseStructuredSettingsOverrides(
      { schemaVersion: SETTINGS_SCHEMA_VERSION, ...patch },
      { platform },
    );
  } catch (error) {
    throw new ValidationException((error as Error).message);
  }
}

export function mergeOverrides(
  current: ISettingsOverrides,
  patch: ISettingsOverrides,
): ISettingsOverrides {
  const next: ISettingsOverrides = {
    schemaVersion: SETTINGS_SCHEMA_VERSION,
    ...(current.runtime || patch.runtime
      ? { runtime: { ...current.runtime, ...patch.runtime } }
      : {}),
    ...(current.server || patch.server
      ? { server: { ...current.server, ...patch.server } }
      : {}),
    ...(current.endpoints || patch.endpoints
      ? { endpoints: { ...current.endpoints, ...patch.endpoints } }
      : {}),
    ...(current.appearance || patch.appearance
      ? { appearance: { ...current.appearance, ...patch.appearance } }
      : {}),
    ...(current.behavior || patch.behavior
      ? { behavior: { ...current.behavior, ...patch.behavior } }
      : {}),
    ...(current.desktop || patch.desktop
      ? { desktop: { ...current.desktop, ...patch.desktop } }
      : {}),
  };

  if (current.plugins || patch.plugins) {
    next.plugins = {
      ...(current.plugins?.enabled !== undefined ||
      patch.plugins?.enabled !== undefined
        ? {
            enabled:
              patch.plugins?.enabled ?? current.plugins?.enabled ?? false,
          }
        : {}),
      ...(current.plugins?.directory !== undefined ||
      patch.plugins?.directory !== undefined
        ? {
            directory:
              patch.plugins?.directory !== undefined
                ? patch.plugins.directory
                : (current.plugins?.directory ?? null),
          }
        : {}),
      ...(current.plugins?.allowLocalPlugins !== undefined ||
      patch.plugins?.allowLocalPlugins !== undefined
        ? {
            allowLocalPlugins:
              patch.plugins?.allowLocalPlugins ??
              current.plugins?.allowLocalPlugins ??
              false,
          }
        : {}),
      ...(current.plugins?.trustedRegistries !== undefined ||
      patch.plugins?.trustedRegistries !== undefined
        ? {
            trustedRegistries:
              patch.plugins?.trustedRegistries !== undefined
                ? [...patch.plugins.trustedRegistries]
                : [...(current.plugins?.trustedRegistries ?? [])],
          }
        : {}),
      ...(current.plugins?.removedPreinstalled !== undefined ||
      patch.plugins?.removedPreinstalled !== undefined
        ? {
            removedPreinstalled:
              patch.plugins?.removedPreinstalled !== undefined
                ? [...patch.plugins.removedPreinstalled]
                : [...(current.plugins?.removedPreinstalled ?? [])],
          }
        : {}),
      ...(current.plugins?.entries !== undefined ||
      patch.plugins?.entries !== undefined
        ? {
            entries: {
              ...(current.plugins?.entries
                ? structuredClone(current.plugins.entries)
                : {}),
              ...(patch.plugins?.entries
                ? structuredClone(patch.plugins.entries)
                : {}),
            },
          }
        : {}),
    };
  }

  return next;
}

export function buildResetOverrides(
  current: ISettingsOverrides,
  scope: SettingsResetScope,
): ISettingsOverrides {
  const nextOverrides: ISettingsOverrides = structuredClone(current);
  const defaults = createDefaultSettingsDocument();

  if (scope === 'appearance' || scope === 'all') {
    nextOverrides.appearance = { ...defaults.appearance };
  }
  if (scope === 'behavior' || scope === 'all') {
    nextOverrides.behavior = { ...defaults.behavior };
  }
  if (scope === 'plugins' || scope === 'all') {
    nextOverrides.plugins = {
      ...defaults.plugins,
      trustedRegistries: [],
      removedPreinstalled: [],
      entries: {},
    };
  }
  if (scope === 'runtime' || scope === 'all') {
    delete nextOverrides.runtime;
  }
  if (scope === 'server' || scope === 'all') {
    delete nextOverrides.server;
  }
  if (scope === 'endpoints' || scope === 'all') {
    delete nextOverrides.endpoints;
  }
  if (scope === 'all') {
    nextOverrides.desktop = {};
  }

  return nextOverrides;
}

export function diffDocuments(
  beforeDoc: ISettingsDocument,
  afterDoc: ISettingsDocument,
): ISettingDiffItem[] {
  const items: ISettingDiffItem[] = [];
  const compareFlat = (
    prefix: string,
    a: Record<string, unknown>,
    b: Record<string, unknown>,
    effect: ISettingDiffItem['effect'],
  ) => {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of [...keys].sort()) {
      if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) {
        items.push({
          path: `${prefix}.${key}`,
          before: a[key],
          after: b[key],
          effect,
        });
      }
    }
  };

  compareFlat(
    'runtime',
    beforeDoc.runtime as unknown as Record<string, unknown>,
    afterDoc.runtime as unknown as Record<string, unknown>,
    'hot-reload',
  );
  compareFlat(
    'server',
    beforeDoc.server as unknown as Record<string, unknown>,
    afterDoc.server as unknown as Record<string, unknown>,
    'restart-required',
  );
  compareFlat(
    'endpoints',
    beforeDoc.endpoints as unknown as Record<string, unknown>,
    afterDoc.endpoints as unknown as Record<string, unknown>,
    'hot-reload',
  );
  compareFlat(
    'appearance',
    beforeDoc.appearance as unknown as Record<string, unknown>,
    afterDoc.appearance as unknown as Record<string, unknown>,
    'instant',
  );
  compareFlat(
    'behavior',
    beforeDoc.behavior as unknown as Record<string, unknown>,
    afterDoc.behavior as unknown as Record<string, unknown>,
    'instant',
  );
  compareFlat(
    'plugins',
    beforeDoc.plugins as unknown as Record<string, unknown>,
    afterDoc.plugins as unknown as Record<string, unknown>,
    'instant',
  );
  compareFlat('desktop', beforeDoc.desktop, afterDoc.desktop, 'instant');
  return items;
}

export function assessSettingsRisk(
  action: 'update' | 'import' | 'reset',
  beforeDoc: ISettingsDocument,
  afterDoc: ISettingsDocument,
  changes: ISettingDiffItem[],
  platform: PathPlatform,
  resetScope?: SettingsResetScope,
): ISettingsRisk {
  const reasons: ISettingsRiskReason[] = [];
  const push = (reason: ISettingsRiskReason) => {
    if (!reasons.some((r) => r.code === reason.code)) {
      reasons.push(reason);
    }
  };

  if (
    parseScanRootPaths(beforeDoc.runtime.scanRootPaths, platform).kind !==
      'all-fixed-drives' &&
    parseScanRootPaths(afterDoc.runtime.scanRootPaths, platform).kind ===
      'all-fixed-drives'
  ) {
    push({
      code: 'BROAD_SCAN_ROOTS',
      level: 'high',
      message:
        'Scanning all fixed drives ("*") grants path access across every non-protected directory on all fixed drives.',
    });
  }

  if (
    beforeDoc.runtime.scanRootPaths !== afterDoc.runtime.scanRootPaths ||
    beforeDoc.runtime.maxScanDepth !== afterDoc.runtime.maxScanDepth
  ) {
    push({
      code: 'SCAN_SCOPE_CHANGED',
      level: 'medium',
      message:
        'Changing scan root paths or depth clears existing scan and disk-usage caches.',
    });
  }

  if (changes.some((c) => c.effect === 'restart-required')) {
    push({
      code: 'SERVER_RESTART_REQUIRED',
      level: 'medium',
      message:
        'Server listener/CORS/API settings require restarting the backend process to take effect.',
    });
  }

  const enablingLocalPlugins =
    afterDoc.plugins.allowLocalPlugins && !beforeDoc.plugins.allowLocalPlugins;
  const changingPluginDir =
    afterDoc.plugins.directory !== beforeDoc.plugins.directory &&
    afterDoc.plugins.directory !== null;
  if (enablingLocalPlugins || changingPluginDir) {
    push({
      code: 'PLUGINS_LOCAL_ENABLED',
      level: 'high',
      message:
        'Allowing local plugin discovery reads plugin manifests from disk (executable plugins remain disabled in v1.0).',
    });
  }

  if (changes.some((c) => c.path.startsWith('endpoints.'))) {
    push({
      code: 'EXTERNAL_ENDPOINTS_CHANGED',
      level: 'high',
      message:
        'Changing external registry, GitHub, or advisory URLs redirects package metadata lookups, plugin downloads, and outgoing web links.',
    });
  }

  if (action === 'reset' && changes.length > 0) {
    push({
      code: 'SETTINGS_RESET',
      level:
        resetScope === 'all' ||
        resetScope === 'runtime' ||
        resetScope === 'server' ||
        resetScope === 'endpoints'
          ? 'medium'
          : 'low',
      message: `Resets ${resetScope ?? 'selected'} settings section(s) cleanly.`,
    });
  }

  const level = reasons.some((r) => r.level === 'high')
    ? 'high'
    : reasons.some((r) => r.level === 'medium')
      ? 'medium'
      : 'low';
  return { level, reasons };
}
