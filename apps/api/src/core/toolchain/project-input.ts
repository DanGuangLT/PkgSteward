import { createHash } from 'node:crypto';
import * as semver from 'semver';
import {
  AppException,
  ForbiddenException,
  NotFoundException,
  ValidationException,
} from '@/common/exceptions/app.exception';
import {
  hasTraversalSegment,
  isFullyQualifiedPath,
  isSameOrInside,
  pathApi,
  toComparable,
} from '@/common/utils/path.util';
import { isSupportedRunnerVersion } from '@/core/toolchain/runner-version-policy';
import {
  PROJECT_DEPENDENCY_GROUPS,
  type IManifestDependency,
  type IManifestInput,
  type IProjectFileStat,
  type IProjectInput,
  type IProjectInputDeps,
  type ProjectAnalysisCode,
  type ProjectLockName,
  type ProjectManager,
  type ProjectScanSnapshot,
} from '@/core/toolchain/toolchain.types';
import {
  compareProjectText,
  isProjectRecord,
  jsonDepthWithinLimit,
} from '@/common/utils/structured-data.util';
import { PROJECT_LOCK_BYTES } from '@/core/npm-registry/registry-spec.util';
import {
  matchesWorkspacePattern,
  parseWorkspacePatterns,
} from '@/core/toolchain/workspace-patterns';

const SMALL_INPUT_BYTES = 1024 * 1024;
const LOCK_NAMES: readonly ProjectLockName[] = [
  'npm-shrinkwrap.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
];
const CONFIG_NAMES = [
  '.npmrc',
  '.yarnrc',
  '.yarnrc.yml',
  'pnpm-workspace.yaml',
] as const;
const REGISTRY_CONFIG_KEY =
  /\b(?:registry|npmRegistryServer|npmScopes|_auth|_authToken|_password)\b/i;

function hasRegistryConfigDirective(
  name: (typeof CONFIG_NAMES)[number],
  text: string,
): boolean {
  const normalized = text.replace(/^\uFEFF/, '');
  for (const line of normalized.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('#')) continue;
    if (name === '.npmrc' && trimmed.startsWith(';')) continue;
    if (REGISTRY_CONFIG_KEY.test(trimmed)) return true;
  }
  return false;
}
interface IInputFile {
  bytes: Buffer;
  text: string;
}

const changedInput = () =>
  new AppException(409, 'Project input changed while reading', 'CONFLICT', {
    reason: 'INPUT_CHANGED',
  });
const inputLimit = () =>
  new ValidationException('Project input exceeds the supported limit', {
    reason: 'LIMIT_EXCEEDED',
  });
const errorCode = (error: unknown): unknown =>
  isProjectRecord(error) ? error.code : undefined;
const isNotFoundAppError = (error: unknown): boolean =>
  error instanceof NotFoundException ||
  (error instanceof AppException &&
    error.statusCode === 404 &&
    error.code === 'NOT_FOUND');
const invalidManifest = (message = 'Invalid package manifest') =>
  new ValidationException(message, { reason: 'MANIFEST_INVALID_JSON' });
const sameStat = (before: IProjectFileStat, after: IProjectFileStat) =>
  before.size === after.size &&
  before.mtimeMs === after.mtimeMs &&
  before.ctimeMs === after.ctimeMs &&
  before.ino === after.ino &&
  before.dev === after.dev &&
  after.isFile() &&
  !after.isSymbolicLink();

function parseManifest(text: string): IManifestInput {
  let raw: unknown;
  try {
    if (!jsonDepthWithinLimit(text)) throw invalidManifest();
    raw = JSON.parse(text) as unknown;
  } catch {
    throw invalidManifest();
  }
  if (!isProjectRecord(raw)) throw invalidManifest();
  for (const field of ['name', 'version', 'packageManager']) {
    if (
      raw[field] !== undefined &&
      raw[field] !== null &&
      typeof raw[field] !== 'string'
    ) {
      throw invalidManifest();
    }
  }
  const dependencies = new Map<string, IManifestDependency>();
  for (const group of PROJECT_DEPENDENCY_GROUPS) {
    const declarations: unknown = raw[group] === undefined ? {} : raw[group];
    if (!isProjectRecord(declarations))
      throw invalidManifest('Invalid dependency declarations');
    for (const [name, spec] of Object.entries(declarations)) {
      if (typeof spec !== 'string')
        throw invalidManifest('Invalid dependency declarations');
      const dependency: IManifestDependency = dependencies.get(name) ?? {
        name,
        declarations: [],
      };
      dependency.declarations.push({ group, spec });
      dependencies.set(name, dependency);
    }
  }
  const optionalPeerNames = new Set<string>();
  if (isProjectRecord(raw.peerDependenciesMeta)) {
    for (const [name, metadata] of Object.entries(raw.peerDependenciesMeta)) {
      if (
        isProjectRecord(metadata) &&
        metadata.optional === true &&
        dependencies
          .get(name)
          ?.declarations.some(({ group }) => group === 'peerDependencies')
      ) {
        optionalPeerNames.add(name);
      }
    }
  }
  const scripts: unknown = raw.scripts === undefined ? {} : raw.scripts;
  if (
    !isProjectRecord(scripts) ||
    Object.values(scripts).some((command) => typeof command !== 'string')
  ) {
    throw invalidManifest('Invalid script declarations');
  }
  return {
    name: typeof raw.name === 'string' ? raw.name : null,
    version: typeof raw.version === 'string' ? raw.version : null,
    packageManager:
      typeof raw.packageManager === 'string' ? raw.packageManager : null,
    dependencies: [...dependencies.values()].sort((a, b) =>
      compareProjectText(a.name, b.name),
    ),
    ...(optionalPeerNames.size ? { optionalPeerNames } : {}),
    scripts: Object.entries(scripts)
      .map(([name, command]) => ({ name, command: command as string }))
      .sort((a, b) => compareProjectText(a.name, b.name)),
  };
}

function selectLock(
  manifest: IManifestInput,
  locks: ReadonlyMap<ProjectLockName, IInputFile | null>,
  warnings: Set<ProjectAnalysisCode>,
): { manager: ProjectManager; name: ProjectLockName | null } {
  const pin = manifest.packageManager?.match(
    /^(npm|pnpm|yarn)@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:\+[0-9A-Za-z.-]+)?$/,
  );
  const packageLockOnly =
    pin?.[1] === 'npm' &&
    isSupportedRunnerVersion('npm', pin[2]) &&
    semver.major(pin[2]) === 12;
  const npm =
    !packageLockOnly && locks.get('npm-shrinkwrap.json')
      ? 'npm-shrinkwrap.json'
      : locks.get('package-lock.json')
        ? 'package-lock.json'
        : null;
  const available = new Map<ProjectManager, ProjectLockName>();
  if (npm) available.set('npm', npm);
  if (locks.get('pnpm-lock.yaml')) available.set('pnpm', 'pnpm-lock.yaml');
  if (locks.get('yarn.lock')) available.set('yarn', 'yarn.lock');
  if (pin && semver.valid(pin[2])) {
    const manager = pin[1] as 'npm' | 'pnpm' | 'yarn';
    const name = available.get(manager) ?? null;
    if (!name)
      warnings.add(available.size ? 'LOCKFILE_MISMATCH' : 'NO_LOCKFILE');
    return { manager, name };
  }
  if (manifest.packageManager !== null) warnings.add('UNSUPPORTED_MANAGER');
  if (available.size > 1) {
    warnings.add('LOCKFILE_MISMATCH');
    return { manager: 'ambiguous', name: null };
  }
  const only = available.entries().next();
  if (!only.done) return { manager: only.value[0], name: only.value[1] };
  warnings.add('NO_LOCKFILE');
  return { manager: 'unknown', name: null };
}

export async function readProjectInput(
  requestPath: string,
  scanSnapshot: ProjectScanSnapshot | null,
  signal: AbortSignal,
  deps: IProjectInputDeps,
): Promise<IProjectInput> {
  signal.throwIfAborted();
  if (
    !requestPath ||
    requestPath.length > 32_768 ||
    requestPath.includes('\0') ||
    !isFullyQualifiedPath(requestPath, deps.platform) ||
    hasTraversalSegment(requestPath)
  ) {
    throw new ValidationException('Invalid project path');
  }
  const api = pathApi(deps.platform);
  const resolvedRequest = api.resolve(requestPath);
  let allowedPath: string;
  try {
    allowedPath = await deps.assertAllowed(resolvedRequest);
  } catch (error) {
    signal.throwIfAborted();
    if (isNotFoundAppError(error)) {
      throw new NotFoundException('Project directory', undefined, {
        reason: 'PROJECT_DIR_MISSING',
      });
    }
    throw error;
  }
  const canonical = api.resolve(allowedPath);
  signal.throwIfAborted();
  const comparable = (value: string) => toComparable(value, deps.platform);
  const rootKey = comparable(canonical);
  if (!scanSnapshot) throw new NotFoundException('Latest scan');
  const scanId = scanSnapshot.scanId;
  const requestKey = comparable(resolvedRequest);
  const member = scanSnapshot.projects.some((project) => {
    const scanned = comparable(api.resolve(project.path));
    return scanned === requestKey || scanned === rootKey;
  });
  if (!member)
    throw new AppException(
      409,
      'Project is not in the latest scan',
      'CONFLICT',
      { reason: 'PROJECT_NOT_SCANNED' },
    );

  // Sequential fixed-file reads keep outstanding reads below the four-file cap.
  const readFixedInDir = async (
    dir: string,
    dirKey: string,
    name: string,
    maximum: number,
    required = false,
  ): Promise<IInputFile | null> => {
    signal.throwIfAborted();
    const file = api.join(dir, name);
    let before: IProjectFileStat;
    try {
      const observed = await deps.fs.lstat(file);
      const regular = observed.isFile();
      const symbolic = observed.isSymbolicLink();
      before = {
        size: observed.size,
        mtimeMs: observed.mtimeMs,
        ctimeMs: observed.ctimeMs,
        ino: observed.ino,
        dev: observed.dev,
        isFile: () => regular,
        isSymbolicLink: () => symbolic,
      };
      signal.throwIfAborted();
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof Error && error.name === 'AbortError') throw error;
      const code = errorCode(error);
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        if (required) {
          throw code === 'ENOTDIR'
            ? new NotFoundException('Project directory', undefined, {
                reason: 'PROJECT_DIR_MISSING',
              })
            : new NotFoundException('Project manifest', undefined, {
                reason: 'MANIFEST_MISSING',
              });
        }
        return null;
      }
      throw new ValidationException('Cannot read project input', {
        reason: 'UNREADABLE_INPUT',
      });
    }
    try {
      if (before.isSymbolicLink())
        throw new ForbiddenException('Linked project input is unsupported');
      if (!before.isFile())
        throw new ValidationException('Project input must be a regular file');
      const real = await deps.fs.realpath(file);
      signal.throwIfAborted();
      if (!isSameOrInside(comparable(real), dirKey, deps.platform))
        throw new ForbiddenException('Project input escapes the project');
      if (
        !Number.isSafeInteger(before.size) ||
        before.size < 0 ||
        before.size > maximum
      )
        throw inputLimit();
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of deps.fs.readChunks(file, signal)) {
        signal.throwIfAborted();
        size += chunk.byteLength;
        if (size > maximum) throw inputLimit();
        chunks.push(Buffer.from(chunk));
      }
      signal.throwIfAborted();
      const after = await deps.fs.lstat(file);
      signal.throwIfAborted();
      const afterReal = await deps.fs.realpath(file);
      signal.throwIfAborted();
      if (
        !sameStat(before, after) ||
        comparable(afterReal) !== comparable(real) ||
        size !== before.size
      )
        throw changedInput();
      const bytes = Buffer.concat(chunks, size);
      return {
        bytes,
        text: new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      };
    } catch (error) {
      signal.throwIfAborted();
      if (
        error instanceof AppException ||
        (error instanceof Error && error.name === 'AbortError')
      )
        throw error;
      if (errorCode(error) === 'ENOENT') throw changedInput();
      throw new ValidationException('Cannot read project input', {
        reason: 'UNREADABLE_INPUT',
      });
    }
  };

  const manifestFile = await readFixedInDir(
    canonical,
    rootKey,
    'package.json',
    SMALL_INPUT_BYTES,
    true,
  );
  signal.throwIfAborted();
  if (!manifestFile)
    throw new NotFoundException('Project manifest', undefined, {
      reason: 'MANIFEST_MISSING',
    });
  const manifest = parseManifest(manifestFile.text);
  const warnings = new Set<ProjectAnalysisCode>();
  if (manifest.dependencies.length > 2000) warnings.add('LIMIT_EXCEEDED');
  const failedInputs = new Map<string, 'LIMIT_EXCEEDED' | 'UNREADABLE_INPUT'>();
  const readOptionalInDir = async (
    dir: string,
    dirKey: string,
    name: string,
    maximum: number,
    targetFailures: Map<string, 'LIMIT_EXCEEDED' | 'UNREADABLE_INPUT'>,
    targetWarnings: Set<ProjectAnalysisCode>,
  ): Promise<IInputFile | null> => {
    try {
      return await readFixedInDir(dir, dirKey, name, maximum);
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof Error && error.name === 'AbortError') throw error;
      const reason: unknown =
        isProjectRecord(error) && isProjectRecord(error.details)
          ? error.details.reason
          : null;
      if (reason === 'INPUT_CHANGED') throw error;
      const code =
        reason === 'LIMIT_EXCEEDED' ? 'LIMIT_EXCEEDED' : 'UNREADABLE_INPUT';
      targetFailures.set(name, code);
      targetWarnings.add(code);
      return null;
    }
  };
  const locks = new Map<ProjectLockName, IInputFile | null>();
  for (const name of LOCK_NAMES)
    locks.set(
      name,
      await readOptionalInDir(
        canonical,
        rootKey,
        name,
        PROJECT_LOCK_BYTES,
        failedInputs,
        warnings,
      ),
    );
  let selected = selectLock(manifest, locks, warnings);
  const configs = new Map<string, IInputFile | null>();
  let registryPolicy: 'REGISTRY_CONFIG_UNSUPPORTED' | null = null;
  for (const name of CONFIG_NAMES) {
    const config = await readOptionalInDir(
      canonical,
      rootKey,
      name,
      SMALL_INPUT_BYTES,
      failedInputs,
      warnings,
    );
    configs.set(name, config);
    if (
      failedInputs.has(name) ||
      (config && hasRegistryConfigDirective(name, config.text))
    )
      registryPolicy = 'REGISTRY_CONFIG_UNSUPPORTED';
  }
  if (registryPolicy) warnings.add(registryPolicy);

  let selectedLock: IInputFile | null = selected.name
    ? (locks.get(selected.name) ?? null)
    : null;
  let importerPath: string | undefined;
  let workspaceRoot: string | null = null;
  let workspaceManifestFile: IInputFile | null = null;
  let workspaceYamlFile: IInputFile | null = null;
  let workspaceLocks: Map<ProjectLockName, IInputFile | null> | null = null;
  let workspaceConfigs: Map<string, IInputFile | null> | null = null;
  let workspaceFailures: Map<
    string,
    'LIMIT_EXCEEDED' | 'UNREADABLE_INPUT'
  > | null = null;
  let workspaceSelected: {
    manager: ProjectManager;
    name: ProjectLockName | null;
  } | null = null;

  if (
    deps.scanRoots?.length &&
    selected.name === null &&
    !warnings.has('LOCKFILE_MISMATCH')
  ) {
    const boundaries = deps.scanRoots
      .filter((entry) => entry !== '*')
      .map((entry) => api.resolve(entry))
      .filter((entry) =>
        isSameOrInside(rootKey, comparable(entry), deps.platform),
      )
      .sort((a, b) => b.length - a.length);
    const boundary =
      boundaries[0] ??
      (deps.scanRoots.includes('*') ? api.parse(canonical).root : null);
    if (boundary && comparable(canonical) !== comparable(boundary)) {
      let at = api.dirname(canonical);
      let depth = 0;
      while (
        ++depth <= 64 &&
        isSameOrInside(comparable(at), comparable(boundary), deps.platform)
      ) {
        signal.throwIfAborted();
        let allowed: string;
        try {
          allowed = await deps.assertAllowed(at);
          signal.throwIfAborted();
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof Error && error.name === 'AbortError')
            throw error;
          if (error instanceof ForbiddenException) break;
          break;
        }
        let stat: IProjectFileStat;
        let real: string;
        try {
          stat = await deps.fs.lstat(at);
          signal.throwIfAborted();
          real = await deps.fs.realpath(at);
          signal.throwIfAborted();
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof Error && error.name === 'AbortError')
            throw error;
          break;
        }
        if (
          comparable(allowed) !== comparable(at) ||
          comparable(real) !== comparable(at) ||
          stat.isSymbolicLink() ||
          stat.isDirectory?.() !== true
        ) {
          break;
        }
        const atKey = comparable(at);
        const probeFailures = new Map<
          string,
          'LIMIT_EXCEEDED' | 'UNREADABLE_INPUT'
        >();
        const probeWarnings = new Set<ProjectAnalysisCode>();
        const ancestorManifest = await readOptionalInDir(
          at,
          atKey,
          'package.json',
          SMALL_INPUT_BYTES,
          probeFailures,
          probeWarnings,
        );
        const ancestorYaml = await readOptionalInDir(
          at,
          atKey,
          'pnpm-workspace.yaml',
          SMALL_INPUT_BYTES,
          probeFailures,
          probeWarnings,
        );
        let ancestorRaw: Record<string, unknown> = {};
        let ancestorManifestValid = true;
        if (ancestorManifest) {
          try {
            if (!jsonDepthWithinLimit(ancestorManifest.text)) {
              ancestorManifestValid = false;
            } else {
              const parsedRaw: unknown = JSON.parse(ancestorManifest.text);
              if (isProjectRecord(parsedRaw)) ancestorRaw = parsedRaw;
              else ancestorManifestValid = false;
            }
          } catch {
            ancestorManifestValid = false;
          }
        }
        const patterns = ancestorManifestValid
          ? parseWorkspacePatterns(ancestorRaw, ancestorYaml?.text ?? null)
          : null;
        const rel = api.relative(at, canonical).replaceAll('\\', '/');
        if (
          patterns !== null &&
          rel &&
          matchesWorkspacePattern(rel, patterns)
        ) {
          workspaceRoot = at;
          workspaceManifestFile = ancestorManifest;
          workspaceYamlFile = ancestorYaml;
          workspaceFailures = probeFailures;
          workspaceLocks = new Map<ProjectLockName, IInputFile | null>();
          for (const name of LOCK_NAMES) {
            workspaceLocks.set(
              name,
              await readOptionalInDir(
                at,
                atKey,
                name,
                PROJECT_LOCK_BYTES,
                workspaceFailures,
                probeWarnings,
              ),
            );
          }
          workspaceConfigs = new Map<string, IInputFile | null>();
          for (const name of CONFIG_NAMES) {
            const config =
              name === 'pnpm-workspace.yaml'
                ? ancestorYaml
                : await readOptionalInDir(
                    at,
                    atKey,
                    name,
                    SMALL_INPUT_BYTES,
                    workspaceFailures,
                    probeWarnings,
                  );
            workspaceConfigs.set(name, config);
            if (
              workspaceFailures.has(name) ||
              (config && hasRegistryConfigDirective(name, config.text))
            ) {
              registryPolicy = 'REGISTRY_CONFIG_UNSUPPORTED';
              warnings.add('REGISTRY_CONFIG_UNSUPPORTED');
            }
          }
          const effectiveManifest: IManifestInput =
            manifest.packageManager !== null
              ? manifest
              : {
                  ...manifest,
                  packageManager:
                    typeof ancestorRaw.packageManager === 'string'
                      ? ancestorRaw.packageManager
                      : null,
                };
          const lockWarnings = new Set<ProjectAnalysisCode>();
          const ancestorSelected = selectLock(
            effectiveManifest,
            workspaceLocks,
            lockWarnings,
          );
          workspaceSelected = ancestorSelected;
          if (ancestorSelected.name) {
            warnings.delete('NO_LOCKFILE');
            for (const code of [...probeWarnings, ...lockWarnings]) {
              warnings.add(code);
            }
            selected = ancestorSelected;
            selectedLock = workspaceLocks.get(ancestorSelected.name) ?? null;
            importerPath = rel;
          } else {
            for (const code of [...probeWarnings, ...lockWarnings]) {
              if (code !== 'NO_LOCKFILE') warnings.add(code);
            }
            if (lockWarnings.has('LOCKFILE_MISMATCH')) {
              warnings.delete('NO_LOCKFILE');
              selected = ancestorSelected;
            }
          }
          break;
        }
        if (comparable(at) === comparable(boundary)) break;
        const parent = api.dirname(at);
        if (parent === at) break;
        at = parent;
      }
    }
  }

  signal.throwIfAborted();
  const hash = createHash('sha256');
  const hashField = (name: string, bytes: Buffer | null) => {
    hash.update(JSON.stringify([name, bytes?.length ?? null]));
    hash.update('\0');
    if (bytes) hash.update(bytes);
    hash.update('\0');
  };
  hashField('root', Buffer.from(rootKey));
  hashField('scanId', Buffer.from(scanId));
  hashField('package.json', manifestFile.bytes);
  for (const name of LOCK_NAMES) {
    const file = locks.get(name);
    // Keep ignored npm 12 shrinkwrap bytes in the input-change fingerprint.
    const hashContents =
      (!workspaceRoot && selected.name === name) ||
      (!workspaceRoot &&
        selected.manager === 'npm' &&
        name === 'npm-shrinkwrap.json');
    hashField(
      name,
      file ? (hashContents ? file.bytes : Buffer.alloc(0)) : null,
    );
  }
  for (const name of CONFIG_NAMES)
    hashField(name, configs.get(name)?.bytes ?? null);
  for (const name of [...LOCK_NAMES, ...CONFIG_NAMES]) {
    hashField(
      `failure:${name}`,
      failedInputs.has(name) ? Buffer.from(failedInputs.get(name)!) : null,
    );
  }
  if (workspaceRoot) {
    hashField('workspace:root', Buffer.from(comparable(workspaceRoot)));
    hashField('workspace:importer', Buffer.from(importerPath ?? ''));
    hashField('workspace:package.json', workspaceManifestFile?.bytes ?? null);
    hashField(
      'workspace:pnpm-workspace.yaml',
      workspaceYamlFile?.bytes ?? null,
    );
    for (const name of LOCK_NAMES) {
      const file = workspaceLocks?.get(name) ?? null;
      const hashContents =
        workspaceSelected?.name === name ||
        (workspaceSelected?.manager === 'npm' &&
          name === 'npm-shrinkwrap.json');
      hashField(
        `workspace:${name}`,
        file ? (hashContents ? file.bytes : Buffer.alloc(0)) : null,
      );
    }
    for (const name of CONFIG_NAMES) {
      hashField(
        `workspace:${name}`,
        workspaceConfigs?.get(name)?.bytes ?? null,
      );
    }
    for (const name of ['package.json', ...LOCK_NAMES, ...CONFIG_NAMES]) {
      hashField(
        `workspace:failure:${name}`,
        workspaceFailures?.has(name)
          ? Buffer.from(workspaceFailures.get(name)!)
          : null,
      );
    }
  }
  return {
    path: canonical,
    requestPath,
    scanId,
    inputHash: hash.digest('hex'),
    readAt: deps.now().toISOString(),
    manifest,
    manager: selected.manager,
    lock:
      selected.name && selectedLock
        ? {
            name: selected.name,
            text: selectedLock.text,
            ...(importerPath ? { importerPath } : {}),
          }
        : null,
    ...(workspaceRoot ? { workspaceRoot } : {}),
    registryPolicy,
    warningCodes: [...warnings].sort(compareProjectText),
  };
}
