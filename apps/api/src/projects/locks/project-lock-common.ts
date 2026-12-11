import * as semver from 'semver';
import {
  compareProjectText,
  isProjectRecord,
  jsonDepthWithinLimit,
  yamlDepthWithinLimit,
  yieldProjectBatch,
} from '@/common/utils/structured-data.util';
import {
  isLockedVersion,
  isRegistryPackageName,
  PROJECT_LOCK_BYTES,
  PROJECT_LOCK_RECORDS,
  registrySourceName,
} from '@/core/npm-registry/registry-spec.util';
import {
  PROJECT_DEPENDENCY_GROUPS,
  type IManifestInput,
  type ProjectAnalysisCode,
} from '@/core/toolchain/toolchain.types';
import type {
  ILockInventory,
  ILockPackage,
  IProjectOutdatedTarget,
} from '@/projects/interfaces/projects.types';

export {
  compareProjectText,
  isLockedVersion,
  isProjectRecord,
  isRegistryPackageName,
  jsonDepthWithinLimit,
  PROJECT_DEPENDENCY_GROUPS,
  PROJECT_LOCK_BYTES,
  PROJECT_LOCK_RECORDS,
  registrySourceName,
  yamlDepthWithinLimit,
  yieldProjectBatch,
};

export const isLocalWorkspaceSpec = (spec: string): boolean =>
  spec.startsWith('workspace:') || spec.startsWith('link:');

export const projectDeclarationKey = (name: string, spec: string): string =>
  JSON.stringify([name, spec]);

// Shared npm-registry identity rules for the three static lock adapters.
export function registryTarget(
  name: string,
  spec: string,
): IProjectOutdatedTarget {
  const declared = { name, declaredSpec: spec };
  let registryName = name;
  let range = spec;
  if (spec.startsWith('npm:')) {
    const alias = /^npm:(@[^/]+\/[^@]+|[^@]+)(?:@(.+))?$/.exec(spec);
    if (alias) {
      registryName = alias[1];
      range = alias[2] ?? 'latest';
    } else
      return {
        ...declared,
        registryName: null,
        spec,
        kind: 'unsupported',
        warning: 'UNSUPPORTED_SPEC',
      };
  }
  if (isRegistryPackageName(name) && isRegistryPackageName(registryName)) {
    if (semver.validRange(range) !== null) {
      return {
        ...declared,
        registryName,
        spec: range,
        kind: 'range',
        warning: null,
      };
    }
    if (/^[A-Za-z][A-Za-z0-9._-]*$/.test(range)) {
      return {
        ...declared,
        registryName,
        spec: range,
        kind: 'tag',
        warning: null,
      };
    }
  }
  return {
    ...declared,
    registryName: null,
    spec,
    kind: 'unsupported',
    warning: 'UNSUPPORTED_SPEC',
  };
}

export function unavailableInventory(
  code: ProjectAnalysisCode,
): ILockInventory {
  return {
    coverage: 'unavailable',
    direct: new Map(),
    directBySpec: new Map(),
    packages: [],
    warningCodes: [code],
    failureCode: code,
  };
}

export function emptyInventory(): ILockInventory {
  return {
    coverage: 'complete',
    direct: new Map(),
    directBySpec: new Map(),
    packages: [],
    warningCodes: [],
    failureCode: null,
  };
}

export function partialInventory(
  result: ILockInventory,
  code: ProjectAnalysisCode = 'UNSUPPORTED_SPEC',
): void {
  if (result.coverage === 'complete') result.coverage = 'partial';
  if (!result.warningCodes.includes(code)) result.warningCodes.push(code);
}

export function recordDirectResolution(
  inventory: ILockInventory,
  name: string,
  spec: string,
  version: string,
): void {
  const versions = inventory.direct.get(name) ?? [];
  versions.push(version);
  inventory.direct.set(name, versions);

  const key = projectDeclarationKey(name, spec);
  const versionsBySpec = inventory.directBySpec.get(key) ?? new Set<string>();
  versionsBySpec.add(version);
  inventory.directBySpec.set(key, versionsBySpec);
}

export function lockedVersionsForSpec(
  inventory: ILockInventory,
  name: string,
  spec: string,
): string[] {
  const versions = inventory.directBySpec.get(
    projectDeclarationKey(name, spec),
  );
  return [...(versions ?? [])].sort(compareProjectText);
}

export function rootSpecsMatch(
  root: unknown,
  manifest: IManifestInput,
  pnpm = false,
): boolean {
  if (!isProjectRecord(root)) return false;
  for (const group of PROJECT_DEPENDENCY_GROUPS) {
    if (pnpm && group === 'peerDependencies') continue;
    const expected = new Map<string, string>();
    for (const dependency of manifest.dependencies) {
      for (const declaration of dependency.declarations) {
        if (declaration.group === group)
          expected.set(dependency.name, declaration.spec);
      }
    }
    const actual: unknown = root[group] ?? {};
    if (!isProjectRecord(actual)) return false;
    for (const name of Object.keys(actual)) {
      if (expected.has(name)) continue;
      const value = actual[name];
      if (
        !pnpm ||
        group !== 'dependencies' ||
        !isProjectRecord(value) ||
        !manifest.dependencies.some(
          (dependency) =>
            dependency.name === name &&
            dependency.declarations.some(
              (declaration) =>
                declaration.group === 'peerDependencies' &&
                declaration.spec === value.specifier,
            ),
        )
      )
        return false;
    }
    for (const [name, spec] of expected) {
      if (!Object.hasOwn(actual, name)) return false;
      const value = actual[name];
      if ((pnpm && isProjectRecord(value) ? value.specifier : value) !== spec)
        return false;
    }
  }
  return true;
}

export function directRegistryNames(manifest: IManifestInput): Set<string> {
  const names = new Set<string>();
  for (const dependency of manifest.dependencies) {
    for (const declaration of dependency.declarations) {
      const target = registryTarget(dependency.name, declaration.spec);
      if (target.registryName) names.add(target.registryName);
    }
  }
  return names;
}

export function normalizeInventory(
  result: ILockInventory,
  manifest: IManifestInput,
): ILockInventory {
  const directNames = directRegistryNames(manifest);
  const unique = new Map<string, ILockPackage>();
  for (const entry of result.packages) {
    unique.set(`${entry.name}\0${entry.version}`, {
      ...entry,
      direct: directNames.has(entry.name),
    });
  }
  result.packages = [...unique.values()].sort(
    (a, b) =>
      compareProjectText(a.name, b.name) ||
      compareProjectText(a.version, b.version),
  );
  result.direct = new Map<string, string[]>(
    [...result.direct]
      .sort(([a], [b]) => compareProjectText(a, b))
      .map(([name, versions]): [string, string[]] => [
        name,
        [...new Set(versions)].sort(compareProjectText),
      ]),
  );
  result.warningCodes.sort(compareProjectText);
  return result;
}

export function versionMatchesTarget(
  version: string,
  target: IProjectOutdatedTarget,
): boolean {
  return target.kind !== 'range' || semver.satisfies(version, target.spec);
}
