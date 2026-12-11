import type { PathPlatform } from '@/common/utils/path.util';

export type ProjectManager = 'npm' | 'pnpm' | 'yarn' | 'unknown' | 'ambiguous';

export type DependencyGroup =
  | 'dependencies'
  | 'devDependencies'
  | 'optionalDependencies'
  | 'peerDependencies';

export const PROJECT_DEPENDENCY_GROUPS: readonly DependencyGroup[] = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
];

export type ProjectLockName =
  'package-lock.json' | 'npm-shrinkwrap.json' | 'pnpm-lock.yaml' | 'yarn.lock';

export type ProjectAnalysisCode =
  | 'INPUT_CHANGED'
  | 'PROJECT_NOT_SCANNED'
  | 'PROJECT_DIR_MISSING'
  | 'MANIFEST_MISSING'
  | 'MANIFEST_INVALID_JSON'
  | 'PROJECT_SYMLINK_REPLACED'
  | 'CANCELLED'
  | 'TIMED_OUT'
  | 'UNREADABLE_INPUT'
  | 'INVALID_LOCKFILE'
  | 'NO_LOCKFILE'
  | 'UNSUPPORTED_LOCKFILE'
  | 'LOCKFILE_MISMATCH'
  | 'UNSUPPORTED_MANAGER'
  | 'UNSUPPORTED_SPEC'
  | 'REGISTRY_CONFIG_UNSUPPORTED'
  | 'LIMIT_EXCEEDED'
  | 'REGISTRY_AUTH_REQUIRED'
  | 'REGISTRY_RATE_LIMITED'
  | 'REGISTRY_UNAVAILABLE'
  | 'PACKAGE_NOT_FOUND'
  | 'DEPRECATED_VERSION'
  | 'INVALID_REGISTRY_RESPONSE'
  | 'INTERNAL_SERVER_ERROR';

export interface IDependencyDeclaration {
  group: DependencyGroup;
  spec: string;
}

export interface IManifestDependency {
  name: string;
  declarations: IDependencyDeclaration[];
}

export interface IProjectScript {
  name: string;
  command: string;
}

export interface IManifestInput {
  name: string | null;
  version: string | null;
  packageManager: string | null;
  dependencies: IManifestDependency[];
  optionalPeerNames?: ReadonlySet<string>;
  scripts: IProjectScript[];
}

export interface IProjectInput {
  path: string;
  requestPath: string;
  scanId: string;
  inputHash: string;
  readAt: string;
  manifest: IManifestInput;
  manager: ProjectManager;
  lock: { name: ProjectLockName; text: string; importerPath?: string } | null;
  workspaceRoot?: string | null;
  registryPolicy: 'REGISTRY_CONFIG_UNSUPPORTED' | null;
  warningCodes: ProjectAnalysisCode[];
}

export interface IProjectFileStat {
  size: number;
  mtimeMs: number;
  ctimeMs: number;
  ino: number;
  dev: number;
  isFile(): boolean;
  isSymbolicLink(): boolean;
  // Optional for existing file-only adapters; disk peeks require a positive check.
  isDirectory?(): boolean;
}

export interface IProjectFs {
  lstat(path: string): Promise<IProjectFileStat>;
  realpath(path: string): Promise<string>;
  readChunks(path: string, signal: AbortSignal): AsyncIterable<Uint8Array>;
}

export interface IProjectInputDeps {
  platform: PathPlatform;
  fs: IProjectFs;
  // Optional scan roots bound ancestor workspace-root lockfile resolution.
  scanRoots?: readonly string[];
  // Adapter delegates to the existing path guard and returns its canonical path.
  assertAllowed(path: string): Promise<string>;
  now(): Date;
}

// Structural slice of scanner's latest scan snapshot consumed by project/toolchain readers.
export interface ProjectScanSnapshot {
  scanId: string;
  projects: {
    path: string;
    name: string | null;
    packageManager: 'pnpm' | 'yarn' | 'npm' | null;
    hasLockfile: boolean;
    lastActivityAt: string;
    nodeModules: {
      exists: boolean;
      path: string;
      sizeBytes: number | null;
      sizeMeasuredAt: string | null;
    };
  }[];
}

export const RUN_ACTIONS = [
  'install_all',
  'install_one',
  'update_all',
  'update_one',
  'upgrade_one',
  'update_many',
  'uninstall_one',
  'ci',
  'audit_fix',
  'script',
] as const;
export type RunAction = (typeof RUN_ACTIONS)[number];

export const RUN_DEPENDENCY_GROUPS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
] as const;
export type RunDependencyGroup = (typeof RUN_DEPENDENCY_GROUPS)[number];

export const RUN_STATUSES = [
  'running',
  'stopping',
  'completed',
  'failed',
  'cancelled',
  'timed_out',
  'termination_failed',
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const RUN_FAILURE_CODES = [
  'PROJECT_NOT_SCANNED',
  'INPUT_CHANGED',
  'WORKSPACE_LEAF',
  'UNSUPPORTED_MANAGER',
  'LOCKFILE_MISMATCH',
  'NO_LOCKFILE',
  'TOOL_NOT_FOUND',
  'TOOL_LAYOUT_UNSUPPORTED',
  'TOOL_VERSION_MISMATCH',
  'CONFIG_UNSUPPORTED',
  'SHRINKWRAP_UNSUPPORTED_NPM12',
  'ANCESTOR_CONFIG_ERROR',
  'PROJECT_DIR_MISSING',
  'MANIFEST_MISSING',
  'MANIFEST_INVALID_JSON',
  'PROJECT_SYMLINK_REPLACED',
  'INVALID_PACKAGE_SPEC',
  'SCRIPT_NOT_FOUND',
  'SCRIPT_NAME_UNSUPPORTED',
  'READERS_RUNNING',
  'RUNNING',
  'REQUEST_MISMATCH',
  'NATIVE_CONSOLE_UNAVAILABLE',
  'NATIVE_PROTOCOL_ERROR',
  'SESSION_INTERRUPTED',
  'RECOVERY_HOLD',
  'SPAWN_FAILED',
  'COMMAND_FAILED',
  'CANCELLED',
  'TIMED_OUT',
  'SHUTDOWN',
  'TERMINATION_UNCONFIRMED',
  'AUDIT_WRITE_FAILED',
  'CACHE_INVALIDATION_FAILED',
  'INTERNAL_SERVER_ERROR',
] as const;
export type RunFailureCode = (typeof RUN_FAILURE_CODES)[number];

export const RUN_WARNING_CODES = [
  'NO_LOCKFILE',
  'PACKAGE_MANAGER_PIN_DIFFERS',
  'OUTPUT_TRUNCATED',
  'OUTPUT_ENCODING_LOSS',
  'LOGS_MAY_CONTAIN_SECRETS',
  'PROJECT_CODE_EXECUTION',
  'PATH_RACE_RESIDUAL',
] as const;
export type RunWarningCode = (typeof RUN_WARNING_CODES)[number];

export type RunnerManager = Extract<ProjectManager, 'npm' | 'pnpm'>;

export const CONSOLE_SHELLS = ['cmd', 'powershell'] as const;
export type NativeShell = (typeof CONSOLE_SHELLS)[number];
export type ConsoleShell = NativeShell;

export const NATIVE_SESSION_PHASES = [
  'starting',
  'initial_running',
  'initial_finished',
  'shell_open',
  'stopping',
  'closed',
  'lost',
] as const;
export type NativeSessionPhase = (typeof NATIVE_SESSION_PHASES)[number];

export interface IRunnerFileIdentity {
  path: string;
  stat: IProjectFileStat;
}

export interface IRunnerFileHandle {
  stat(): Promise<IProjectFileStat>;
  readChunks(signal: AbortSignal): AsyncIterable<Uint8Array>;
  close(): Promise<void>;
}

export interface IRunnerFs extends IProjectFs {
  open(path: string): Promise<IRunnerFileHandle>;
}

export type IRunnerNpm10InstallCompat =
  | { revision: 1; supported: false; fingerprint: string }
  | {
      revision: 1;
      supported: true;
      preload: string;
      source: string;
      loader: string;
      sourceSha256: string;
      loaderSha256: string;
      preloadSha256: string;
    };

export interface IRunnerNpm10CompatSnapshot {
  compat: IRunnerNpm10InstallCompat;
  identities: IRunnerFileIdentity[];
}

export interface IRunnerTool {
  manager: RunnerManager;
  version: string;
  file: string;
  entry: string | null;
  packageDir: string;
  identities: IRunnerFileIdentity[];
  npm10InstallCompat?: IRunnerNpm10InstallCompat;
  // Kept separate so an unsupported compatibility asset cannot invalidate the core tool.
  npm10InstallCompatIdentities?: IRunnerFileIdentity[];
}

export interface IRunnerToolSnapshot {
  platform: PathPlatform;
  execPath: string;
  // Internal test override; production resolves against process.versions.node.
  nodeVersion?: string;
  env: Readonly<NodeJS.ProcessEnv>;
  projectPaths: readonly string[];
  signal: AbortSignal;
}

export interface IRunnerWorkspace {
  kind: 'standalone' | 'root' | 'leaf';
  root: string | null;
}

export interface IRunnerInput {
  requestPath: string;
  path: string;
  scanId: string;
  inputHash: string;
  manifest: IManifestInput;
  scripts: Record<string, unknown>;
  manager: ProjectManager;
  tool: IRunnerTool | null;
  reason: RunFailureCode | null;
  warnings: RunWarningCode[];
  workspace: IRunnerWorkspace;
  lockFiles: ProjectLockName[];
  identities: IRunnerFileIdentity[];
}

export interface IRunnerInputDeps {
  platform: PathPlatform;
  fs: IRunnerFs;
  signal: AbortSignal;
  // Fixed scan roots bound ancestor reads; never read above them or a drive root.
  scanRoots: readonly string[];
  assertAllowed(path: string): Promise<string>;
  getScanSnapshot(): ProjectScanSnapshot | null;
  resolveTool(manager: RunnerManager): Promise<IRunnerTool>;
  now(): Date;
}

export interface IRunnerCommand {
  file: string;
  args: string[];
  cwd: string;
  manager: RunnerManager;
  version: string;
}

export interface IRunnerPackageSpec {
  name: string;
  version: string | null;
  spec: string;
}

export interface IRunLogChunk {
  seq: number;
  stream: 'stdout' | 'stderr';
  text: string;
}

export interface IRunLogPage {
  jobId: string;
  firstCursor: number;
  nextCursor: number;
  endCursor: number;
  truncated: boolean;
  droppedBytes: number;
  chunks: IRunLogChunk[];
}
