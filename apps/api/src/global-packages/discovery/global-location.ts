import type {
  GlobalProbeSpawn,
  IGlobalCommand,
  IGlobalProbeResult,
  IGlobalResolvedLocation,
  IGlobalTool,
} from '@/global-packages/interfaces/global-packages.runtime';
import type { GlobalManager } from '@/global-packages/interfaces/global-packages.types';
import type { IExternalEndpoints } from '@/config/external-endpoints';
import type { IRunnerFs } from '@/core/toolchain/toolchain.types';
import { launchRun } from '@/core/toolchain/runner-process';
import type {
  IRunProcess,
  IRunProcessDeps,
  IRunProcessExit,
} from '@/core/toolchain/runner-process';
import { win32 } from 'node:path';
import { createHash } from 'node:crypto';
import { AppException } from '@/common/exceptions/app.exception';
import { toWin32PathKey } from '@/common/utils/path.util';
import type { GlobalReasonCode } from '@/global-packages/interfaces/global-packages.types';
import {
  assertGlobalConfigUnchanged,
  captureGlobalEnvironment,
  GLOBAL_CONFIG_FILE_LIMIT,
  GLOBAL_CONFIG_TOTAL_LIMIT,
  parseGlobalNpmrc,
} from '@/global-packages/config/global-config';
import {
  assertGlobalLauncher,
  buildGlobalQuery,
  isGlobalAbsolutePath,
  isPnpmGlobalVersion,
} from '@/global-packages/execution/global-command';
import type { GlobalQuery } from '@/global-packages/execution/global-command';
import {
  readRunnerFile,
  resolveRunnerTool,
  revalidateRunnerTool,
} from '@/core/toolchain/runner-tool';
import { resolveYarnGlobalTool } from '@/global-packages/execution/yarn-global-command';
import { readPnpmGlobalConfig } from '@/global-packages/config/pnpm-global-config';
import { readPnpm10GlobalConfig } from '@/global-packages/config/pnpm10-global-config';
import {
  assertYarnLocationLayout,
  readYarnGlobalConfig,
} from '@/global-packages/config/yarn-global-config';
import type { IPnpm10GlobalConfig } from '@/global-packages/interfaces/pnpm10-global.types';

const failure = (reason: GlobalReasonCode): AppException =>
  new AppException(409, 'Global location or probe is unavailable', 'CONFLICT', {
    reason,
  });
const comparable = toWin32PathKey;
const inside = (path: string, parent: string): boolean =>
  comparable(path) === comparable(parent) ||
  comparable(path).startsWith(`${comparable(parent)}\\`);
const overlaps = (a: string, b: string): boolean =>
  inside(a, b) || inside(b, a);
const missing = (error: unknown): boolean =>
  error !== null &&
  typeof error === 'object' &&
  'code' in error &&
  error.code === 'ENOENT';

// Directory enumeration is required by this adapter; the runtime must supply it.
export interface IGlobalDirectoryAccess {
  readdir(path: string): Promise<readonly string[]>;
}
export async function readGlobalDirectory(
  fs: IRunnerFs,
  path: string,
  signal: AbortSignal,
): Promise<readonly string[]> {
  signal.throwIfAborted();
  const directoryFs = fs as unknown as IGlobalDirectoryAccess;
  if (typeof directoryFs.readdir !== 'function')
    throw failure('CONFIG_UNSUPPORTED');
  const rawNames: unknown = await directoryFs.readdir(path);
  signal.throwIfAborted();
  if (!Array.isArray(rawNames) || rawNames.length > 40_000)
    throw failure('CONFIG_UNSUPPORTED');
  const entries: readonly unknown[] = rawNames;
  const names: string[] = [];
  for (const name of entries) {
    if (
      typeof name !== 'string' ||
      !name ||
      /[\\/:]/.test(name) ||
      Array.from(name).some(
        (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
      ) ||
      name === '.' ||
      name === '..'
    )
      throw failure('CONFIG_UNSUPPORTED');
    names.push(name);
  }
  return names;
}

// M6 owns actual execa launch, output drain and verified process-tree stopping.
export interface IGlobalProbeBindings {
  launch?: typeof launchRun;
  retain?(process: IRunProcess): void;
  launchFailed?(): void;
}
export function createGlobalProbeSpawn(
  tool: IGlobalTool,
  deps: IRunProcessDeps,
  bindings: IGlobalProbeBindings = {},
): GlobalProbeSpawn {
  return async (file, args, options) => {
    options.signal.throwIfAborted();
    if (tool.manager !== 'npm' && tool.manager !== 'pnpm')
      throw failure('TOOL_LAYOUT_UNSUPPORTED');
    assertGlobalLauncher(tool.manager, tool);
    if (
      file !== tool.file ||
      (tool.entry !== null && args[0] !== tool.entry) ||
      !Number.isFinite(options.timeout) ||
      options.timeout <= 0
    )
      throw failure('TOOL_LAYOUT_UNSUPPORTED');
    const stop = new AbortController();
    const signal = AbortSignal.any([options.signal, stop.signal]);
    let timedOut = false;
    let overflowed = false;
    const sizes = { stdout: 0, stderr: 0 };
    const output: Buffer[] = [];
    const timer = deps.clock.setTimeout(() => {
      if (signal.aborted) return;
      timedOut = true;
      stop.abort(new Error('Probe deadline exceeded'));
    }, options.timeout);
    try {
      let process: IRunProcess;
      try {
        process = (bindings.launch ?? launchRun)(
          {
            file,
            args: [...args],
            cwd: options.cwd,
            manager: tool.manager,
            version: tool.version,
          },
          options.env,
          {
            signal,
            onExit: () => undefined,
            onOutput: (stream: 'stdout' | 'stderr', chunk: Buffer) => {
              sizes[stream] += chunk.byteLength;
              if (sizes[stream] > options.maxBuffer[stream]) {
                overflowed = true;
                if (!signal.aborted)
                  stop.abort(new Error('Probe capture limit exceeded'));
              } else if (stream === 'stdout' && !overflowed)
                output.push(Buffer.from(chunk));
            },
          },
          deps,
        );
      } catch (error) {
        bindings.launchFailed?.();
        throw error;
      }
      bindings.retain?.(process);
      const result: IRunProcessExit = await process.settled;
      return {
        stdout: Buffer.concat(output),
        stderr: Buffer.alloc(0),
        exitCode: result.exitCode,
        terminationVerified: result.termination === 'verified',
        overflowed: overflowed || result.outputTruncated,
        timedOut,
      };
    } finally {
      deps.clock.clearTimeout(timer);
    }
  };
}

// Walk every ancestor: checking only a leaf realpath misses replaced junction parents.
export async function assertGlobalDirectory(
  path: string,
  fs: IRunnerFs,
  signal: AbortSignal,
  allowMissing = false,
): Promise<void> {
  if (!isGlobalAbsolutePath(path)) throw failure('LOCATION_AMBIGUOUS');
  const normalized = win32.resolve(path);
  const root = win32.parse(normalized).root;
  let current = root;
  for (const part of normalized.slice(root.length).split('\\')) {
    current = win32.join(current, part);
    signal.throwIfAborted();
    try {
      const stat = await fs.lstat(current);
      signal.throwIfAborted();
      if (stat.isSymbolicLink() || !stat.isDirectory?.())
        throw failure('LOCATION_AMBIGUOUS');
      const real = await fs.realpath(current);
      signal.throwIfAborted();
      if (comparable(real) !== comparable(current))
        throw failure('LOCATION_AMBIGUOUS');
    } catch (error) {
      signal.throwIfAborted();
      if (allowMissing && missing(error)) return;
      throw failure('LOCATION_AMBIGUOUS');
    }
  }
}

export interface IGlobalLocationDeps {
  fs: IRunnerFs;
  environment: Readonly<NodeJS.ProcessEnv>;
  execPath: string;
  paths: {
    cacheDir: string;
    appInstallDir: string;
    sourceCheckoutDir: string | null;
    appRootDir?: string | null;
    portableBaseDir?: string | null;
    dataDir: string;
  };
  scannedProjectPaths: readonly string[];
  signal: AbortSignal;
  spawn: GlobalProbeSpawn;
  endpoints?: IExternalEndpoints;
  makeDirectory(path: string): Promise<void>;
}

export async function runGlobalProbe(
  command: IGlobalCommand,
  kind: 'path' | 'list',
  signal: AbortSignal,
  spawn: GlobalProbeSpawn,
): Promise<IGlobalProbeResult> {
  signal.throwIfAborted();
  if (!isGlobalAbsolutePath(command.file) || !Array.isArray(command.args))
    throw failure('TOOL_LAYOUT_UNSUPPORTED');
  const maximum = (kind === 'path' ? 1 : 8) * 1024 * 1024;
  let result: IGlobalProbeResult;
  try {
    result = await spawn(command.file, command.args, {
      cwd: command.cwd,
      env: command.env,
      signal,
      timeout: 30_000,
      maxBuffer: { stdout: maximum, stderr: 64 * 1024 },
      shell: false,
      extendEnv: false,
      stdin: 'ignore',
      encoding: 'buffer',
      reject: false,
    });
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof AppException) throw error;
    throw failure('COMMAND_FAILED');
  }
  if (!result.terminationVerified) throw failure('TERMINATION_UNCONFIRMED');
  signal.throwIfAborted();
  if (result.timedOut) throw failure('TIMED_OUT');
  if (
    result.overflowed ||
    result.stdout.byteLength > maximum ||
    result.stderr.byteLength > 64 * 1024
  )
    throw failure('LIMIT_EXCEEDED');
  if (result.exitCode !== 0) throw failure('COMMAND_FAILED');
  // Stderr is deliberately not propagated: it can contain config values or credentials.
  return { ...result, stderr: Buffer.alloc(0) };
}

async function probeLocationPaths(
  commands: readonly IGlobalCommand[],
  signal: AbortSignal,
  spawn: GlobalProbeSpawn,
): Promise<string[]> {
  const stop = new AbortController();
  const siblingStopped = new Error('Global location sibling probe stopped');
  const probeSignal = AbortSignal.any([signal, stop.signal]);
  const paths: string[] = [];
  const failures: { index: number; error: unknown }[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (!probeSignal.aborted && next < commands.length) {
      const index = next++;
      try {
        // A slot covers launch, output drain and Windows tree verification.
        const result = await runGlobalProbe(
          commands[index],
          'path',
          probeSignal,
          spawn,
        );
        signal.throwIfAborted();
        let path: string;
        try {
          path = new TextDecoder('utf-8', { fatal: true })
            .decode(result.stdout)
            .replace(/\r?\n$/, '');
        } catch {
          throw failure('LOCATION_AMBIGUOUS');
        }
        if (!isGlobalAbsolutePath(path)) throw failure('LOCATION_AMBIGUOUS');
        paths[index] = win32.resolve(path);
      } catch (error) {
        // Sibling cancellation must not replace the originating probe error.
        if (error !== siblingStopped) failures.push({ index, error });
        stop.abort(siblingStopped);
      }
    }
  };
  // Never return while a sibling still owns a process/verification slot.
  await Promise.allSettled([worker(), worker()]);
  if (failures.length)
    throw failures.sort((a, b) => a.index - b.index)[0].error;
  signal.throwIfAborted();
  return paths;
}

export const GLOBAL_CWD_TEMP_PREFIX = 'pkgsteward-global-cwd-';

const readWindowsEnv = (
  environment: Readonly<NodeJS.ProcessEnv>,
  name: string,
): string | undefined => {
  const upper = name.toUpperCase();
  const match = Object.entries(environment).find(
    ([key]) => key.toUpperCase() === upper,
  );
  const value = match?.[1];
  return typeof value === 'string' && value.trim() !== ''
    ? value.trim()
    : undefined;
};

// Package managers climb from cwd looking for package.json/.npmrc. A cache inside
// the app or checkout tree would find the repo's own files, so use a per-process
// empty folder under the OS temp dir instead. Outside those trees keep the
// cache-based folder.
export function resolveGlobalProbeCwd(
  deps: Pick<IGlobalLocationDeps, 'paths' | 'environment'> & { pid?: number },
  osTempDir?: string,
): string {
  const {
    cacheDir,
    appInstallDir,
    sourceCheckoutDir,
    appRootDir,
    portableBaseDir,
  } = deps.paths;
  const appRoots = [
    appInstallDir,
    sourceCheckoutDir,
    appRootDir,
    portableBaseDir,
  ].filter((root): root is string => typeof root === 'string' && root !== '');
  const inApp = appRoots.some((root) => overlaps(cacheDir, root));
  if (!inApp) return win32.join(cacheDir, 'global-packages-cwd');
  const base =
    readWindowsEnv(deps.environment, 'TEMP') ??
    readWindowsEnv(deps.environment, 'TMP') ??
    (typeof osTempDir === 'string' && osTempDir.trim() !== ''
      ? osTempDir.trim()
      : undefined);
  if (!base || !isGlobalAbsolutePath(base)) throw failure('CONFIG_UNSUPPORTED');
  const resolved = win32.resolve(base);
  if (appRoots.some((root) => overlaps(resolved, root)))
    throw failure('CONFIG_UNSUPPORTED');
  return win32.join(
    resolved,
    `${GLOBAL_CWD_TEMP_PREFIX}${String(deps.pid ?? process.pid)}`,
  );
}

async function prepareCwd(
  deps: IGlobalLocationDeps,
  manager: GlobalManager = 'npm',
): Promise<{
  cwd: string;
  ancestorConfigs: IGlobalResolvedLocation['configIdentities'];
}> {
  const cwd = resolveGlobalProbeCwd(deps);
  await assertGlobalDirectory(cwd, deps.fs, deps.signal, true);
  const ancestorConfigs: IGlobalResolvedLocation['configIdentities'] = [];
  const budget = { remaining: GLOBAL_CONFIG_TOTAL_LIMIT };
  const candidateNames = [
    'package.json',
    '.npmrc',
    ...(manager === 'yarn' ? ['.yarnrc', '.yarnrc.yml'] : []),
    'pnpm-workspace.yaml',
    '.pnpmfile.cjs',
    'pnpmfile.cjs',
    '.pnp.cjs',
  ];
  let ancestor = cwd;
  for (;;) {
    for (const name of candidateNames) {
      try {
        await deps.fs.lstat(win32.join(ancestor, name));
        deps.signal.throwIfAborted();
        if (name === '.npmrc') {
          const file = win32.join(ancestor, name);
          const data = await readRunnerFile(
            file,
            GLOBAL_CONFIG_FILE_LIMIT,
            deps.fs,
            deps.signal,
            'win32',
            {
              budget,
              checkParent: () =>
                assertGlobalDirectory(ancestor, deps.fs, deps.signal),
            },
          );
          if (
            !data ||
            !parseGlobalNpmrc(data.text, deps.endpoints).provenanceKnown ||
            /^\s*(?:include|onload-script|pnpmfile|global-pnpmfile)\s*=/im.test(
              data.text,
            )
          )
            throw failure('CONFIG_UNSUPPORTED');
          ancestorConfigs.push({
            file: data.identity,
            sha256: createHash('sha256').update(data.bytes).digest('hex'),
          });
          continue;
        }
        if (manager === 'yarn' && name === '.yarnrc') {
          const file = win32.join(ancestor, name);
          const data = await readRunnerFile(
            file,
            GLOBAL_CONFIG_FILE_LIMIT,
            deps.fs,
            deps.signal,
            'win32',
            {
              budget,
              checkParent: () =>
                assertGlobalDirectory(ancestor, deps.fs, deps.signal),
            },
          );
          if (!data) throw failure('CONFIG_UNSUPPORTED');
          ancestorConfigs.push({
            file: data.identity,
            sha256: createHash('sha256').update(data.bytes).digest('hex'),
          });
          continue;
        }
        throw failure('CONFIG_UNSUPPORTED');
      } catch (error) {
        deps.signal.throwIfAborted();
        if (!missing(error)) throw error;
      }
    }
    const parent = win32.dirname(ancestor);
    if (ancestor === parent) break;
    ancestor = parent;
  }
  try {
    await deps.fs.lstat(cwd);
  } catch (error) {
    deps.signal.throwIfAborted();
    if (!missing(error)) throw failure('CONFIG_UNSUPPORTED');
    await deps.makeDirectory(cwd);
    deps.signal.throwIfAborted();
  }
  await assertGlobalDirectory(cwd, deps.fs, deps.signal);
  if ((await readGlobalDirectory(deps.fs, cwd, deps.signal)).length !== 0)
    throw failure('CONFIG_UNSUPPORTED');
  return { cwd, ancestorConfigs };
}

function assertLocationScope(path: string, deps: IGlobalLocationDeps): void {
  if (!isGlobalAbsolutePath(path)) throw failure('LOCATION_AMBIGUOUS');
  const root = win32.parse(path).root;
  const forbiddenTrees = [
    'Windows',
    'ProgramData',
    '$Recycle.Bin',
    'System Volume Information',
    'Recovery',
  ];
  if (forbiddenTrees.some((name) => inside(path, win32.join(root, name))))
    throw failure('LOCATION_AMBIGUOUS');
  if (
    ['Program Files', 'Program Files (x86)', 'Users'].some(
      (name) => comparable(path) === comparable(win32.join(root, name)),
    )
  )
    throw failure('LOCATION_AMBIGUOUS');
  const profile = Object.entries(deps.environment).find(
    ([key]) => key.toUpperCase() === 'USERPROFILE',
  )?.[1];
  if (profile && comparable(path) === comparable(profile))
    throw failure('LOCATION_AMBIGUOUS');
  for (const protectedPath of [
    deps.paths.appInstallDir,
    deps.paths.sourceCheckoutDir,
    deps.paths.appRootDir,
    deps.paths.portableBaseDir,
    deps.paths.dataDir,
    ...deps.scannedProjectPaths,
  ])
    if (protectedPath && overlaps(path, protectedPath))
      throw failure('LOCATION_AMBIGUOUS');
}

async function collectProtectedToolDirs(
  primary: GlobalManager,
  snapshot: Parameters<typeof resolveRunnerTool>[1],
  fs: IRunnerFs,
): Promise<readonly string[]> {
  const dirs: string[] = [];
  for (const other of (['npm', 'pnpm', 'yarn'] as const).filter(
    (candidate) => candidate !== primary,
  )) {
    try {
      const sibling =
        other === 'yarn'
          ? await resolveYarnGlobalTool(snapshot, fs)
          : await resolveRunnerTool(other, snapshot, fs);
      dirs.push(sibling.packageDir);
    } catch (error) {
      snapshot.signal.throwIfAborted();
      if (
        !(error instanceof AppException) ||
        ![
          'TOOL_NOT_FOUND',
          'TOOL_VERSION_MISMATCH',
          'TOOL_LAYOUT_UNSUPPORTED',
        ].includes(
          String((error.details as { reason?: string } | undefined)?.reason),
        )
      )
        throw error;
    }
  }
  return dirs;
}

export async function discoverGlobalLocation(
  manager: GlobalManager,
  deps: IGlobalLocationDeps,
): Promise<IGlobalResolvedLocation> {
  deps.signal.throwIfAborted();
  if (manager === 'pnpm') return discoverPnpmGlobalLocation(deps);
  if (manager === 'yarn') return discoverYarnGlobalLocation(deps);
  const captured = captureGlobalEnvironment(deps.environment);
  const snapshot = {
    platform: 'win32' as const,
    execPath: deps.execPath,
    env: deps.environment,
    projectPaths: deps.scannedProjectPaths,
    signal: deps.signal,
  };
  const tool = await resolveRunnerTool(manager, snapshot, deps.fs);
  deps.signal.throwIfAborted();
  await revalidateRunnerTool(tool, deps.fs, deps.signal);
  deps.signal.throwIfAborted();
  const siblingToolDirs = await collectProtectedToolDirs(
    manager,
    snapshot,
    deps.fs,
  );
  const { cwd, ancestorConfigs } = await prepareCwd(deps, manager);
  const queries: GlobalQuery[] = [
    'prefix',
    'root',
    'userconfig',
    'globalconfig',
    'cache',
  ];
  const paths = await probeLocationPaths(
    queries.map((query) =>
      buildGlobalQuery({
        manager,
        tool,
        cwd,
        environment: deps.environment,
        captured,
        query,
      }),
    ),
    deps.signal,
    deps.spawn,
  );
  const found = new Map<GlobalQuery, string>(
    queries.map((query, index) => [query, paths[index]]),
  );
  const globalRoot = found.get('root')!;
  const prefix = found.get('prefix')!;
  const globalDir = null;
  const binDir = prefix;
  const cacheDir = found.get('cache') ?? null;
  const storeDir = null;
  if (comparable(globalRoot) !== comparable(win32.join(prefix, 'node_modules')))
    throw failure('LOCATION_AMBIGUOUS');
  for (const path of [
    prefix,
    globalDir,
    globalRoot,
    binDir,
    cacheDir,
    storeDir,
  ]) {
    if (path === null) continue;
    assertLocationScope(path, deps);
    await assertGlobalDirectory(path, deps.fs, deps.signal);
  }
  const userConfig = found.get('userconfig')!;
  const globalConfig = found.get('globalconfig')!;
  const overrides: [string | undefined, string | null][] = [
    [captured.npm_config_userconfig, userConfig],
    [captured.npm_config_globalconfig, globalConfig],
    [captured.npm_config_prefix, prefix],
    [captured.npm_config_cache, cacheDir],
  ];
  if (
    overrides.some(
      ([expected, actual]) =>
        expected !== undefined &&
        (actual === null || comparable(expected) !== comparable(actual)),
    )
  )
    throw failure('LOCATION_AMBIGUOUS');
  const configIdentities: IGlobalResolvedLocation['configIdentities'] = [];
  const missingConfigPaths: string[] = [];
  const budget = { remaining: GLOBAL_CONFIG_TOTAL_LIMIT };
  const configs = new Map(
    [userConfig, globalConfig].map((file) => [comparable(file), file]),
  );
  for (const file of configs.values()) {
    await assertGlobalDirectory(
      win32.dirname(file),
      deps.fs,
      deps.signal,
      true,
    );
    try {
      const data = await readRunnerFile(
        file,
        GLOBAL_CONFIG_FILE_LIMIT,
        deps.fs,
        deps.signal,
        'win32',
        {
          optional: true,
          budget,
          checkParent: () =>
            assertGlobalDirectory(win32.dirname(file), deps.fs, deps.signal),
        },
      );
      deps.signal.throwIfAborted();
      if (!data) {
        missingConfigPaths.push(file);
        continue;
      }
      configIdentities.push({
        file: data.identity,
        sha256: createHash('sha256').update(data.bytes).digest('hex'),
      });
    } catch (error) {
      deps.signal.throwIfAborted();
      if (error instanceof AppException) throw error;
      throw failure('CONFIG_UNSUPPORTED');
    }
  }
  await revalidateRunnerTool(tool, deps.fs, deps.signal);
  if (
    ancestorConfigs.some(
      (identity) =>
        ![userConfig, globalConfig].some(
          (path) => comparable(path) === comparable(identity.file.path),
        ),
    )
  )
    throw failure('CONFIG_UNSUPPORTED');
  assertGlobalConfigUnchanged(
    ancestorConfigs,
    configIdentities.filter((identity) =>
      ancestorConfigs.some(
        (ancestor) =>
          comparable(ancestor.file.path) === comparable(identity.file.path),
      ),
    ),
  );
  return {
    manager,
    tool,
    prefix,
    globalDir,
    globalRoot,
    binDir,
    cacheDir,
    storeDir,
    userConfig,
    globalConfig,
    configIdentities,
    missingConfigPaths,
    cwd,
    protectedPaths: [
      ...new Set([
        tool.packageDir,
        ...siblingToolDirs,
        tool.file,
        deps.paths.appInstallDir,
        ...(deps.paths.sourceCheckoutDir ? [deps.paths.sourceCheckoutDir] : []),
        ...(deps.paths.appRootDir ? [deps.paths.appRootDir] : []),
        ...(deps.paths.portableBaseDir ? [deps.paths.portableBaseDir] : []),
        deps.paths.dataDir,
      ]),
    ],
  };
}

async function discoverPnpmGlobalLocation(
  deps: IGlobalLocationDeps,
): Promise<IGlobalResolvedLocation> {
  const { fs, signal } = deps;
  signal.throwIfAborted();
  const snapshot = {
    platform: 'win32' as const,
    execPath: deps.execPath,
    env: deps.environment,
    projectPaths: deps.scannedProjectPaths,
    signal,
  };
  const tool = await resolveRunnerTool('pnpm', snapshot, fs);
  // Refuse unsupported versions before reading their configuration.
  if (!isPnpmGlobalVersion(tool.version))
    throw failure('TOOL_VERSION_MISMATCH');
  await revalidateRunnerTool(tool, fs, signal);
  signal.throwIfAborted();
  const siblingToolDirs = await collectProtectedToolDirs('pnpm', snapshot, fs);
  const { cwd, ancestorConfigs } = await prepareCwd(deps, 'pnpm');
  const configDeps = {
    fs,
    signal,
    tool,
    cwd,
    environment: deps.environment,
    endpoints: deps.endpoints,
    // Source parents may be a user profile or the installed tool. They are
    // read-only inputs; destination scope is checked separately below.
    checkDirectory: (path: string) =>
      assertGlobalDirectory(path, fs, signal, true),
  };
  const pnpm10 = tool.version.startsWith('10.')
    ? await readPnpm10GlobalConfig(configDeps)
    : undefined;
  const pnpm11 = pnpm10 ? undefined : await readPnpmGlobalConfig(configDeps);
  const pnpm = (pnpm10 ?? pnpm11)!;
  for (const path of [
    pnpm.homeDir,
    pnpm.globalDir,
    pnpm.globalRoot,
    pnpm.binDir,
    pnpm.storeDir,
    pnpm.cacheDir,
    pnpm.stateDir,
    pnpm.configDir,
  ]) {
    if (path !== null) assertLocationScope(path, deps);
  }
  if (pnpm10) assertPnpm10LocationLayout(pnpm10, pnpm10.storeDir);
  else if (
    overlaps(pnpm.globalRoot, pnpm.binDir) ||
    (pnpm.storeDir &&
      (overlaps(pnpm.storeDir, pnpm.globalRoot) ||
        overlaps(pnpm.storeDir, pnpm.binDir)))
  )
    throw failure('LOCATION_AMBIGUOUS');
  if (
    ancestorConfigs.some(
      (ancestor) =>
        !pnpm.configIdentities.some(
          (identity) =>
            comparable(identity.file.path) === comparable(ancestor.file.path),
        ),
    )
  )
    throw failure('CONFIG_UNSUPPORTED');
  assertGlobalConfigUnchanged(
    ancestorConfigs,
    pnpm.configIdentities.filter((identity) =>
      ancestorConfigs.some(
        (ancestor) =>
          comparable(identity.file.path) === comparable(ancestor.file.path),
      ),
    ),
  );
  await revalidateRunnerTool(tool, fs, signal);
  signal.throwIfAborted();
  return {
    manager: 'pnpm',
    tool,
    prefix: null,
    globalDir: pnpm.globalDir,
    globalRoot: pnpm.globalRoot,
    binDir: pnpm.binDir,
    cacheDir: pnpm.cacheDir,
    storeDir: pnpm10 ? null : pnpm.storeDir,
    userConfig: pnpm10 ? pnpm10.userConfig : pnpm11!.authFile,
    globalConfig: pnpm10
      ? pnpm10.globalConfig
      : win32.join(pnpm.configDir, 'config.yaml'),
    configIdentities: [...pnpm.configIdentities],
    missingConfigPaths: [...pnpm.missingConfigPaths],
    ...(pnpm10 ? { pnpm10 } : { pnpm: pnpm11 }),
    cwd,
    protectedPaths: [
      ...new Set([
        tool.packageDir,
        ...siblingToolDirs,
        tool.file,
        deps.paths.appInstallDir,
        ...(deps.paths.sourceCheckoutDir ? [deps.paths.sourceCheckoutDir] : []),
        ...(deps.paths.appRootDir ? [deps.paths.appRootDir] : []),
        ...(deps.paths.portableBaseDir ? [deps.paths.portableBaseDir] : []),
        deps.paths.dataDir,
      ]),
    ],
  };
}

async function discoverYarnGlobalLocation(
  deps: IGlobalLocationDeps,
): Promise<IGlobalResolvedLocation> {
  const { fs, signal } = deps;
  signal.throwIfAborted();
  const snapshot = {
    platform: 'win32' as const,
    execPath: deps.execPath,
    env: deps.environment,
    projectPaths: deps.scannedProjectPaths,
    signal,
  };
  const tool = await resolveYarnGlobalTool(snapshot, fs);
  await revalidateRunnerTool(tool, fs, signal);
  signal.throwIfAborted();
  const siblingToolDirs = await collectProtectedToolDirs('yarn', snapshot, fs);
  const { cwd, ancestorConfigs } = await prepareCwd(deps, 'yarn');
  const yarn = await readYarnGlobalConfig({
    fs,
    signal,
    tool,
    cwd,
    dataDir: deps.paths.dataDir,
    environment: deps.environment,
    endpoints: deps.endpoints,
    checkDirectory: (path) => assertGlobalDirectory(path, fs, signal, true),
  });
  for (const path of [
    yarn.prefixDir,
    yarn.globalDir,
    yarn.globalRoot,
    yarn.binDir,
    yarn.cacheDir,
  ]) {
    assertLocationScope(path, deps);
  }
  assertYarnLocationLayout(yarn);
  if (
    ancestorConfigs.some(
      (ancestor) =>
        !yarn.configIdentities.some(
          (identity) =>
            comparable(identity.file.path) === comparable(ancestor.file.path),
        ),
    )
  )
    throw failure('CONFIG_UNSUPPORTED');
  assertGlobalConfigUnchanged(
    ancestorConfigs,
    yarn.configIdentities.filter((identity) =>
      ancestorConfigs.some(
        (ancestor) =>
          comparable(identity.file.path) === comparable(ancestor.file.path),
      ),
    ),
  );
  await revalidateRunnerTool(tool, fs, signal);
  signal.throwIfAborted();
  return {
    manager: 'yarn',
    tool,
    prefix: yarn.prefixDir,
    globalDir: yarn.globalDir,
    globalRoot: yarn.globalRoot,
    binDir: yarn.binDir,
    cacheDir: yarn.cacheDir,
    storeDir: null,
    userConfig: yarn.userYarnrc,
    globalConfig: yarn.globalYarnrc,
    configIdentities: [...yarn.configIdentities],
    missingConfigPaths: [...yarn.missingConfigPaths],
    yarn,
    cwd,
    protectedPaths: [
      ...new Set([
        tool.packageDir,
        ...siblingToolDirs,
        tool.file,
        deps.paths.appInstallDir,
        ...(deps.paths.sourceCheckoutDir ? [deps.paths.sourceCheckoutDir] : []),
        ...(deps.paths.appRootDir ? [deps.paths.appRootDir] : []),
        ...(deps.paths.portableBaseDir ? [deps.paths.portableBaseDir] : []),
        deps.paths.dataDir,
      ]),
    ],
  };
}

export function assertPnpm10LocationLayout(
  config: IPnpm10GlobalConfig,
  store: string | null,
): void {
  const { homeDir, globalDir, binDir } = config;
  const defaultBin = comparable(binDir) === comparable(homeDir);
  const permitted = (path: string): boolean =>
    defaultBin &&
    comparable(path) !== comparable(binDir) &&
    inside(path, binDir);
  if (
    (overlaps(globalDir, binDir) && !permitted(globalDir)) ||
    (store &&
      (overlaps(store, globalDir) ||
        (overlaps(store, binDir) && !permitted(store))))
  )
    throw failure('LOCATION_AMBIGUOUS');
}

export function assertGlobalLocationsDistinct(
  locations: readonly IGlobalResolvedLocation[],
): void {
  for (let i = 0; i < locations.length; i++) {
    for (let j = i + 1; j < locations.length; j++) {
      const a = locations[i];
      const b = locations[j];
      if (
        a.manager === b.manager ||
        overlaps(a.globalRoot, b.globalRoot) ||
        overlaps(a.binDir, b.binDir) ||
        inside(a.binDir, b.globalRoot) ||
        inside(b.binDir, a.globalRoot)
      )
        throw failure('LOCATION_AMBIGUOUS');
    }
  }
}
