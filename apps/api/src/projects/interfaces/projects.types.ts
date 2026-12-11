import type { PathPlatform } from '@/common/utils/path.util';
import type { IScanResult } from '@/scanner/interfaces/scanner.types';

export type ProjectManager = 'npm' | 'pnpm' | 'yarn' | 'unknown' | 'ambiguous';
export type AnalysisStatus =
  'running' | 'completed' | 'cancelled' | 'timed_out' | 'failed';
export type AnalysisSectionState =
  'pending' | 'running' | 'complete' | 'partial' | 'unavailable';
export type AnalysisPhase =
  'reading' | 'outdated' | 'audit' | 'validating' | 'done';
export type DependencyGroup =
  | 'dependencies'
  | 'devDependencies'
  | 'optionalDependencies'
  | 'peerDependencies';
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
export interface IProjectDependencyDeclaration extends IDependencyDeclaration {
  lockedVersions: string[];
}
export interface IProjectDependency extends IManifestDependency {
  declarations: IProjectDependencyDeclaration[];
  lockedVersions: string[];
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
export interface IProjectDetail {
  path: string;
  requestPath: string;
  activeAnalysisJobId?: string;
  name: string | null;
  version: string | null;
  manager: ProjectManager;
  packageManager: string | null;
  lockfile: string | null;
  lockfileScope?: 'project' | 'workspace';
  scanId: string;
  inputHash: string;
  readAt: string;
  dependencies: IProjectDependency[];
  scripts: IProjectScript[];
  warnings: ProjectAnalysisCode[];
  diskUsage: { sizeBytes: number; measuredAt: string } | null;
}
export interface IProjectOutdated {
  name: string;
  registryName: string;
  declaredSpec: string;
  lockedVersions: string[];
  wanted: string | null;
  latest: string | null;
  behindWanted: boolean | null;
  behindLatest: boolean | null;
  warning: ProjectAnalysisCode | null;
}
export interface IProjectAdvisory {
  id: string;
  name: string;
  title: string;
  url: string | null;
  severity: 'info' | 'low' | 'moderate' | 'high' | 'critical' | 'unknown';
  range: string;
  affectedVersions: string[];
  direct: boolean;
}
export interface IAnalysisSection<T> {
  state: AnalysisSectionState;
  items: T[];
  warningCodes: ProjectAnalysisCode[];
  failureCode: ProjectAnalysisCode | null;
  checkedCount: number;
  totalCount: number | null;
}
export interface IProjectAnalysisStart {
  jobId: string;
  status: AnalysisStatus;
}
export interface IProjectAnalysisJob extends IProjectAnalysisStart {
  path: string;
  requestPath: string;
  scanId: string;
  inputHash: string;
  phase: AnalysisPhase;
  partial: boolean;
  stale: boolean;
  startedAt: string;
  finishedAt: string | null;
  checkedAt: string | null;
  outdated: IAnalysisSection<IProjectOutdated>;
  audit: IAnalysisSection<IProjectAdvisory>;
  warningCodes: ProjectAnalysisCode[];
  failureCode: ProjectAnalysisCode | null;
}
export interface IAnalysisResult {
  outdated: IAnalysisSection<IProjectOutdated>;
  audit: IAnalysisSection<IProjectAdvisory>;
  partial: boolean;
  warningCodes: ProjectAnalysisCode[];
}
export type ProjectLockName =
  'package-lock.json' | 'npm-shrinkwrap.json' | 'pnpm-lock.yaml' | 'yarn.lock';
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
export interface ILockPackage {
  name: string;
  version: string;
  direct: boolean;
}
export interface ILockInventory {
  coverage: 'complete' | 'partial' | 'unavailable';
  direct: Map<string, string[]>;
  directBySpec: Map<string, Set<string>>;
  packages: ILockPackage[];
  warningCodes: ProjectAnalysisCode[];
  failureCode: ProjectAnalysisCode | null;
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
// Production adapter streams bytes; readProjectInput counts them before parsing.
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
export type ProjectScanSnapshot = Pick<IScanResult, 'scanId' | 'projects'>;
export interface IProjectOutdatedTarget {
  name: string;
  registryName: string | null;
  declaredSpec: string;
  spec: string;
  kind: 'range' | 'tag' | 'unsupported';
  warning: ProjectAnalysisCode | null;
}
