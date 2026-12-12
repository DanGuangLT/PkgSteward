import type { IExternalEndpoints } from '@/config/external-endpoints';
import type {
  ILockInventory,
  ILockPackage,
  IManifestInput,
} from '@/projects/interfaces/projects.types';
import {
  emptyInventory,
  isLocalWorkspaceSpec,
  isLockedVersion,
  isProjectRecord,
  isRegistryPackageName,
  jsonDepthWithinLimit,
  normalizeInventory,
  partialInventory,
  recordDirectResolution,
  PROJECT_LOCK_BYTES,
  PROJECT_LOCK_RECORDS,
  registrySourceName,
  registryTarget,
  rootSpecsMatch,
  unavailableInventory,
  versionMatchesTarget,
  yieldProjectBatch,
} from '@/projects/locks/project-lock-common';

function findNpmPackageLocation(
  packages: Record<string, unknown>,
  importerPath: string,
  name: string,
): string {
  if (!importerPath) return `node_modules/${name}`;
  const segments = importerPath.split('/').filter(Boolean);
  for (let len = segments.length; len >= 1; len--) {
    const candidate = `${segments.slice(0, len).join('/')}/node_modules/${name}`;
    if (Object.hasOwn(packages, candidate)) return candidate;
  }
  return `node_modules/${name}`;
}

export async function readNpmLock(
  text: string,
  manifest: IManifestInput,
  signal: AbortSignal,
  importerPath = '',
  endpoints?: Pick<IExternalEndpoints, 'npmRegistryHost' | 'yarnRegistryHost'>,
): Promise<ILockInventory> {
  signal.throwIfAborted();
  if (Buffer.byteLength(text) > PROJECT_LOCK_BYTES)
    return unavailableInventory('LIMIT_EXCEEDED');
  if (!jsonDepthWithinLimit(text))
    return unavailableInventory('INVALID_LOCKFILE');
  await yieldProjectBatch(signal);
  let lock: unknown;
  try {
    lock = JSON.parse(text) as unknown;
  } catch {
    return unavailableInventory('INVALID_LOCKFILE');
  }
  signal.throwIfAborted();
  if (!isProjectRecord(lock) || !Object.hasOwn(lock, 'lockfileVersion'))
    return unavailableInventory('INVALID_LOCKFILE');
  if (lock.lockfileVersion !== 2 && lock.lockfileVersion !== 3)
    return unavailableInventory('UNSUPPORTED_LOCKFILE');
  if (!isProjectRecord(lock.packages))
    return unavailableInventory('INVALID_LOCKFILE');
  const packages = lock.packages;
  const importer = Object.hasOwn(packages, importerPath)
    ? packages[importerPath]
    : undefined;
  if (!rootSpecsMatch(importer, manifest))
    return unavailableInventory('LOCKFILE_MISMATCH');
  const keys = Object.keys(packages).filter((key) => key !== '');
  if (keys.length > PROJECT_LOCK_RECORDS)
    return unavailableInventory('LIMIT_EXCEEDED');
  // Each parent path is a prefix of its bundled child paths.
  keys.sort();
  const result = emptyInventory();
  const byLocation = new Map<string, ILockPackage>();
  for (let index = 0; index < keys.length; index++) {
    if (index % 256 === 0) await yieldProjectBatch(signal);
    const location = keys[index];
    const entry = packages[location];
    if (
      !/(?:^|\/)node_modules\//.test(location) ||
      (isProjectRecord(entry) && entry.link === true)
    )
      continue;
    const inferred = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)$/.exec(
      location,
    )?.[1];
    if (
      !inferred ||
      !isRegistryPackageName(inferred) ||
      location.includes('\\') ||
      location.split('/').includes('..') ||
      !isProjectRecord(entry) ||
      !isLockedVersion(entry.version)
    ) {
      partialInventory(result);
      continue;
    }
    const parentIndex = location.lastIndexOf('/node_modules/');
    const parent = parentIndex < 0 ? '' : location.slice(0, parentIndex);
    const bundled = entry.inBundle === true && byLocation.has(parent);
    const name = bundled
      ? inferred
      : registrySourceName(entry.resolved, false, endpoints);
    if (
      !name ||
      (!bundled &&
        entry.name !== undefined &&
        (typeof entry.name !== 'string' || entry.name !== name))
    ) {
      partialInventory(result);
      continue;
    }
    const normalized = { name, version: entry.version, direct: false };
    result.packages.push(normalized);
    byLocation.set(location, normalized);
  }
  for (let index = 0; index < manifest.dependencies.length; index++) {
    if (index % 256 === 0) await yieldProjectBatch(signal);
    const dependency = manifest.dependencies[index];
    const location = findNpmPackageLocation(
      packages,
      importerPath,
      dependency.name,
    );
    const rawEntry = packages[location];
    const resolved = byLocation.get(location);
    for (const declaration of dependency.declarations) {
      if (isLocalWorkspaceSpec(declaration.spec)) continue;
      if (
        declaration.group === 'peerDependencies' &&
        manifest.optionalPeerNames?.has(dependency.name) &&
        !Object.hasOwn(packages, location)
      ) {
        continue;
      }
      const target = registryTarget(dependency.name, declaration.spec);
      if (
        target.registryName &&
        isProjectRecord(rawEntry) &&
        rawEntry.link === true
      )
        continue;
      if (
        !target.registryName ||
        !resolved ||
        resolved.name !== target.registryName
      ) {
        partialInventory(result);
        continue;
      }
      if (!versionMatchesTarget(resolved.version, target))
        return unavailableInventory('LOCKFILE_MISMATCH');
      recordDirectResolution(
        result,
        dependency.name,
        declaration.spec,
        resolved.version,
      );
    }
  }
  signal.throwIfAborted();
  return normalizeInventory(result, manifest);
}
