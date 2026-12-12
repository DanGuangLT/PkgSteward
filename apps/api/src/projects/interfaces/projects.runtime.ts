import type {
  AnalysisPhase,
  IAnalysisResult,
  ILockInventory,
  IProjectInput,
  IProjectInputDeps,
  ProjectScanSnapshot,
} from '@/projects/interfaces/projects.types';

import type {
  IProjectRegistry,
  IRegistryPackageMetadata,
  RegistryAdvisories,
  RegistryVersions,
} from '@/core/npm-registry/npm-registry.types';

export type {
  IProjectRegistry,
  IRegistryPackageMetadata,
  RegistryAdvisories,
  RegistryVersions,
};

export type ProjectInventoryBuilder = (
  input: IProjectInput,
  signal: AbortSignal,
) => Promise<ILockInventory>;

export interface IProjectAnalysisUpdate extends IAnalysisResult {
  phase: AnalysisPhase;
}

export interface IProjectAnalysisDeps {
  registry: IProjectRegistry;
  buildInventory: ProjectInventoryBuilder;
  now(): Date;
  onSnapshot(snapshot: IProjectAnalysisUpdate): void;
}

export type ProjectAnalyzer = (
  input: IProjectInput,
  signal: AbortSignal,
  deps: IProjectAnalysisDeps,
) => Promise<IAnalysisResult>;

// G3 binds these read-only adapters to existing Scanner/DiskUsage/gate/config.
export interface IProjectsLifecycleDeps {
  getLatest(): ProjectScanSnapshot;
  assertIdle(): void;
  enterRead?(): symbol;
  leaveRead?(token: symbol): void;
  peekCompletedSize(
    canonicalPath: string,
  ): { sizeBytes: number; measuredAt: string } | null;
  now(): Date;
  timeoutMs: number | undefined;
}

export interface IProjectsRuntime {
  input: IProjectInputDeps;
  lifecycle: IProjectsLifecycleDeps;
  registry: IProjectRegistry;
  analyze: ProjectAnalyzer;
}
