import type {
  DependencyGroup,
  IDependencyDeclaration,
  IManifestDependency,
  IManifestInput,
  IProjectFileStat,
  IProjectFs,
  IProjectInput,
  IProjectInputDeps,
  IProjectScript,
  ProjectAnalysisCode,
  ProjectLockName,
  ProjectManager,
  ProjectScanSnapshot,
} from '@/core/toolchain/toolchain.types';

export type {
  DependencyGroup,
  IDependencyDeclaration,
  IManifestDependency,
  IManifestInput,
  IProjectFileStat,
  IProjectFs,
  IProjectInput,
  IProjectInputDeps,
  IProjectScript,
  ProjectAnalysisCode,
  ProjectLockName,
  ProjectManager,
  ProjectScanSnapshot,
};

export type AnalysisStatus =
  'running' | 'completed' | 'cancelled' | 'timed_out' | 'failed';
export type AnalysisSectionState =
  'pending' | 'running' | 'complete' | 'partial' | 'unavailable';
export type AnalysisPhase =
  'reading' | 'outdated' | 'audit' | 'validating' | 'done';

export interface IProjectDependencyDeclaration extends IDependencyDeclaration {
  lockedVersions: string[];
}
export interface IProjectDependency extends IManifestDependency {
  declarations: IProjectDependencyDeclaration[];
  lockedVersions: string[];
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
export interface IProjectOutdatedTarget {
  name: string;
  registryName: string | null;
  declaredSpec: string;
  spec: string;
  kind: 'range' | 'tag' | 'unsupported';
  warning: ProjectAnalysisCode | null;
}
