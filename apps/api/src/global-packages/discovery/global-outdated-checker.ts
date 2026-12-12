import * as semver from 'semver';
import { AppException } from '@/common/exceptions/app.exception';
import type { IExternalEndpoints } from '@/config/external-endpoints';
import { discoverGlobalLocation } from '@/global-packages/discovery/global-location';
import {
  globalFail,
  globalReasonOf,
  type GlobalStateReader,
  type RegistryBaseInput,
} from '@/global-packages/discovery/global-state-reader';
import type {
  IGlobalRegistryInput,
  IGlobalResolvedLocation,
  IGlobalServiceRuntime,
} from '@/global-packages/interfaces/global-packages.runtime';
import {
  GLOBAL_DISABLED_MANAGERS,
  type GlobalManager,
  type IGlobalOutdatedItem,
  type IGlobalOutdatedRequest,
  type IGlobalOutdatedResult,
  type IGlobalOutdatedSkippedManager,
  type IGlobalPackage,
  type IGlobalSnapshot,
} from '@/global-packages/interfaces/global-packages.types';
import type { GlobalRegistry } from '@/global-packages/registry/global-registry';

const OUTDATED_PACKAGE_LIMIT = 100;
const OUTDATED_TIMEOUT_MS = 30_000;
const OUTDATED_CONCURRENCY = 4;

export function pickLatestVersion(versions: {
  versions: readonly string[];
  tags: Readonly<Record<string, string>>;
}): string | null {
  if (Object.hasOwn(versions.tags, 'latest')) return versions.tags.latest;
  const stable = versions.versions
    .filter((entry) => {
      const parsed = semver.parse(entry);
      return parsed !== null && parsed.prerelease.length === 0;
    })
    .sort(semver.rcompare);
  return stable[0] ?? null;
}

export async function checkGlobalOutdated(
  input: IGlobalOutdatedRequest,
  snapshot: IGlobalSnapshot | null,
  deps: {
    runtime: IGlobalServiceRuntime;
    registry: GlobalRegistry;
    reader: GlobalStateReader;
    liveEndpoints: () => IExternalEndpoints;
  },
): Promise<IGlobalOutdatedResult> {
  const { runtime, registry, reader, liveEndpoints } = deps;
  if (!snapshot) {
    return {
      checkedAt: runtime.now().toISOString(),
      items: [],
      skippedManagers: [],
    };
  }
  const candidates = input.manager
    ? snapshot.managers.filter((entry) => entry.manager === input.manager)
    : snapshot.managers;
  const skippedManagers: IGlobalOutdatedSkippedManager[] = [];
  const managerPackages: {
    manager: GlobalManager;
    packages: IGlobalPackage[];
  }[] = [];
  for (const entry of candidates) {
    if (!entry.available || GLOBAL_DISABLED_MANAGERS.includes(entry.manager)) {
      skippedManagers.push({
        manager: entry.manager,
        reason:
          entry.reason ??
          (GLOBAL_DISABLED_MANAGERS.includes(entry.manager)
            ? 'MANAGER_DISABLED'
            : 'INVENTORY_FAILED'),
      });
      continue;
    }
    const manageable = entry.packages.filter(
      (pkg) => pkg.status === 'manageable',
    );
    if (manageable.length > 0) {
      managerPackages.push({
        manager: entry.manager,
        packages: manageable,
      });
    }
  }
  const totalPackages = managerPackages.reduce(
    (sum, entry) => sum + entry.packages.length,
    0,
  );
  if (totalPackages > OUTDATED_PACKAGE_LIMIT) {
    throw globalFail('LIMIT_EXCEEDED');
  }
  if (totalPackages === 0) {
    skippedManagers.sort((a, b) => a.manager.localeCompare(b.manager));
    return {
      checkedAt: runtime.now().toISOString(),
      items: [],
      skippedManagers,
    };
  }

  const timeoutController = new AbortController();
  const timer = runtime.setTimer(
    () => timeoutController.abort(new Error('Global outdated timed out')),
    OUTDATED_TIMEOUT_MS,
  );
  const items: IGlobalOutdatedItem[] = [];
  try {
    const tasks: {
      manager: GlobalManager;
      location: IGlobalResolvedLocation;
      baseInput: RegistryBaseInput;
      pkg: IGlobalPackage;
    }[] = [];
    for (const group of managerPackages) {
      if (timeoutController.signal.aborted) {
        skippedManagers.push({
          manager: group.manager,
          reason: 'REGISTRY_UNAVAILABLE',
        });
        continue;
      }
      try {
        const location = await discoverGlobalLocation(group.manager, {
          fs: runtime.fs,
          environment: runtime.environment,
          execPath: runtime.execPath,
          paths: runtime.paths,
          scannedProjectPaths: runtime.scannedProjectPaths(),
          signal: timeoutController.signal,
          spawn: (file, args, options) => runtime.probe(file, args, options),
          endpoints: liveEndpoints(),
          makeDirectory: (path) => runtime.makeDirectory(path),
        });
        const baseInput = await reader.readManagerRegistryInputBase(
          location,
          timeoutController.signal,
        );
        for (const pkg of group.packages) {
          tasks.push({
            manager: group.manager,
            location,
            baseInput,
            pkg,
          });
        }
      } catch (error) {
        skippedManagers.push({
          manager: group.manager,
          reason: timeoutController.signal.aborted
            ? 'REGISTRY_UNAVAILABLE'
            : error instanceof AppException
              ? globalReasonOf(error)
              : 'INVENTORY_FAILED',
        });
      }
    }

    let nextIndex = 0;
    const runWorker = async () => {
      while (true) {
        const currentIndex = nextIndex++;
        if (currentIndex >= tasks.length) return;
        const task = tasks[currentIndex];
        const policyInput: IGlobalRegistryInput = {
          ...task.baseInput,
          packageName: task.pkg.name,
          action: 'change',
        };
        const decision = reader.registryDecision(task.location, policyInput);
        if (!decision.changeAllowed) {
          items.push({
            manager: task.manager,
            name: task.pkg.name,
            currentVersion: task.pkg.version,
            latestVersion: null,
            behindLatest: false,
            deprecated: false,
            warning: decision.reason ?? 'REGISTRY_CONFIG_UNSUPPORTED',
          });
          continue;
        }
        if (timeoutController.signal.aborted) {
          items.push({
            manager: task.manager,
            name: task.pkg.name,
            currentVersion: task.pkg.version,
            latestVersion: null,
            behindLatest: false,
            deprecated: false,
            warning: 'REGISTRY_UNAVAILABLE',
          });
          continue;
        }
        try {
          const versions = await registry.getVersions(
            { ...policyInput, manager: task.manager },
            timeoutController.signal,
          );
          const latestVersion = pickLatestVersion(versions);
          const behindLatest = Boolean(
            latestVersion &&
            semver.valid(task.pkg.version) &&
            semver.valid(latestVersion) &&
            semver.gt(latestVersion, task.pkg.version),
          );
          const deprecated = versions.deprecatedVersions.includes(
            task.pkg.version,
          );
          items.push({
            manager: task.manager,
            name: task.pkg.name,
            currentVersion: task.pkg.version,
            latestVersion,
            behindLatest,
            deprecated,
            warning: null,
          });
        } catch (error) {
          items.push({
            manager: task.manager,
            name: task.pkg.name,
            currentVersion: task.pkg.version,
            latestVersion: null,
            behindLatest: false,
            deprecated: false,
            warning: timeoutController.signal.aborted
              ? 'REGISTRY_UNAVAILABLE'
              : error instanceof AppException
                ? globalReasonOf(error)
                : 'REGISTRY_UNAVAILABLE',
          });
        }
      }
    };
    const workerCount = Math.min(OUTDATED_CONCURRENCY, tasks.length);
    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  } finally {
    runtime.clearTimer(timer);
  }

  items.sort(
    (a, b) =>
      a.manager.localeCompare(b.manager) || a.name.localeCompare(b.name),
  );
  skippedManagers.sort((a, b) => a.manager.localeCompare(b.manager));
  return {
    checkedAt: runtime.now().toISOString(),
    items,
    skippedManagers,
  };
}
