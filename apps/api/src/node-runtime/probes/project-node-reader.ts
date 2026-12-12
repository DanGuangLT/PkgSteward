import type { Stats } from 'node:fs';
import { lstat, readFile, realpath } from 'node:fs/promises';
import {
  isSameOrInside,
  pathApi,
  toComparable,
  toPathPlatform,
} from '@/common/utils/path.util';
import type {
  IProjectNodeRequirement,
  ProjectManifestState,
} from '@/node-runtime/interfaces/node-runtime.types';
import { normalizeNodeRequirement } from '@/node-runtime/parsers/node-version.parser';

const MAX_VERSION_FILE_BYTES = 1024;
const MAX_PACKAGE_JSON_BYTES = 2 * 1024 * 1024;

export interface IProjectNodeFsDeps {
  lstat: (filePath: string) => Promise<Stats>;
  realpath: (filePath: string) => Promise<string>;
  readFile: (filePath: string, encoding: 'utf8') => Promise<string>;
}

const defaultFsDeps: IProjectNodeFsDeps = {
  lstat: (filePath) => lstat(filePath),
  realpath: (filePath) => realpath(filePath),
  readFile: (filePath, encoding) => readFile(filePath, encoding),
};

export interface IProjectNodeConfigRead {
  packageName: string | null;
  manifestState: ProjectManifestState;
  requirements: IProjectNodeRequirement[];
}

type SafeFileReadResult =
  { ok: true; content: string } | { ok: false; reason: 'missing' | 'invalid' };

interface IPackageJsonInspection {
  state: ProjectManifestState;
  packageName: string | null;
  requirement: IProjectNodeRequirement | null;
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

async function readSafeProjectFileWithStatus(
  projectDirReal: string,
  comparableRoot: string,
  fileName: string,
  maxBytes: number,
  deps: IProjectNodeFsDeps,
): Promise<SafeFileReadResult> {
  const platform = toPathPlatform();
  const candidate = pathApi(platform).join(projectDirReal, fileName);

  let stat: Stats;
  try {
    stat = await deps.lstat(candidate);
  } catch (error) {
    const code = getErrorCode(error);
    return {
      ok: false,
      reason: code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'invalid',
    };
  }

  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > maxBytes) {
    return { ok: false, reason: 'invalid' };
  }

  try {
    const realFile = await deps.realpath(candidate);
    if (
      !isSameOrInside(
        toComparable(realFile, platform),
        comparableRoot,
        platform,
      )
    ) {
      return { ok: false, reason: 'invalid' };
    }

    const content = await deps.readFile(realFile, 'utf8');
    if (Buffer.byteLength(content, 'utf8') > maxBytes) {
      return { ok: false, reason: 'invalid' };
    }
    return { ok: true, content };
  } catch {
    return { ok: false, reason: 'invalid' };
  }
}

async function readSafeProjectTextFile(
  projectDirReal: string,
  comparableRoot: string,
  fileName: string,
  maxBytes: number,
  deps: IProjectNodeFsDeps,
): Promise<string | null> {
  const result = await readSafeProjectFileWithStatus(
    projectDirReal,
    comparableRoot,
    fileName,
    maxBytes,
    deps,
  );
  return result.ok ? result.content : null;
}

async function readPackageJsonManifest(
  projectDirReal: string,
  comparableRoot: string,
  deps: IProjectNodeFsDeps,
): Promise<IPackageJsonInspection> {
  const result = await readSafeProjectFileWithStatus(
    projectDirReal,
    comparableRoot,
    'package.json',
    MAX_PACKAGE_JSON_BYTES,
    deps,
  );

  if (!result.ok) {
    return {
      state:
        result.reason === 'missing' ? 'missing_manifest' : 'invalid_manifest',
      packageName: null,
      requirement: null,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(result.content.replace(/^\uFEFF/, ''));
  } catch {
    return { state: 'invalid_manifest', packageName: null, requirement: null };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { state: 'invalid_manifest', packageName: null, requirement: null };
  }

  const record = parsed as Record<string, unknown>;
  const packageName =
    typeof record.name === 'string' && record.name.trim().length > 0
      ? record.name.trim()
      : null;

  let requirement: IProjectNodeRequirement | null = null;
  const engines = record.engines;
  if (
    engines &&
    typeof engines === 'object' &&
    !Array.isArray(engines) &&
    typeof (engines as Record<string, unknown>).node === 'string'
  ) {
    const raw = ((engines as Record<string, unknown>).node as string).trim();
    if (raw.length > 0) {
      requirement = {
        source: 'package.json#engines.node',
        raw,
        ...normalizeNodeRequirement(raw),
      };
    }
  }

  return { state: 'ok', packageName, requirement };
}

function extractFirstRawLine(content: string): string | null {
  const lines = content
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const firstMeaningful = lines.find((line) => !line.startsWith('#'));
  return firstMeaningful && firstMeaningful.length > 0 ? firstMeaningful : null;
}

export async function readProjectNodeConfig(
  projectDir: string,
  deps: IProjectNodeFsDeps = defaultFsDeps,
): Promise<IProjectNodeConfigRead> {
  const platform = toPathPlatform();
  let projectDirReal: string;
  try {
    projectDirReal = await deps.realpath(projectDir);
  } catch {
    return {
      packageName: null,
      manifestState: 'invalid_manifest',
      requirements: [],
    };
  }
  const comparableRoot = toComparable(projectDirReal, platform);

  const [nvmrcText, nodeVersionText, manifest] = await Promise.all([
    readSafeProjectTextFile(
      projectDirReal,
      comparableRoot,
      '.nvmrc',
      MAX_VERSION_FILE_BYTES,
      deps,
    ),
    readSafeProjectTextFile(
      projectDirReal,
      comparableRoot,
      '.node-version',
      MAX_VERSION_FILE_BYTES,
      deps,
    ),
    readPackageJsonManifest(projectDirReal, comparableRoot, deps),
  ]);

  const requirements: IProjectNodeRequirement[] = [];
  for (const [source, text] of [
    ['.nvmrc', nvmrcText],
    ['.node-version', nodeVersionText],
  ] as const) {
    if (text === null) continue;
    const raw = extractFirstRawLine(text);
    if (!raw) continue;
    requirements.push({
      source,
      raw,
      ...normalizeNodeRequirement(raw),
    });
  }

  if (manifest.requirement !== null) {
    requirements.push(manifest.requirement);
  }

  return {
    packageName: manifest.packageName,
    manifestState: manifest.state,
    requirements,
  };
}

export async function defaultDirectoryChecker(
  realPath: string,
): Promise<boolean> {
  try {
    return (await lstat(realPath)).isDirectory();
  } catch {
    return false;
  }
}

export async function readProjectNodeRequirements(
  projectDir: string,
  deps: IProjectNodeFsDeps = defaultFsDeps,
): Promise<IProjectNodeRequirement[]> {
  const config = await readProjectNodeConfig(projectDir, deps);
  return config.requirements;
}
