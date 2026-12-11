import {
  CONSOLE_SHELLS,
  NATIVE_SESSION_PHASES,
  RUN_ACTIONS,
  RUN_DEPENDENCY_GROUPS,
  RUN_FAILURE_CODES,
  RUN_STATUSES,
  RUN_WARNING_CODES,
  type ConsoleShell,
  type IRunLogChunk,
  type IRunLogPage,
  type IRunnerCommand,
  type IRunnerFileHandle,
  type IRunnerFileIdentity,
  type IRunnerFs,
  type IRunnerInput,
  type IRunnerInputDeps,
  type IRunnerNpm10CompatSnapshot,
  type IRunnerNpm10InstallCompat,
  type IRunnerPackageSpec,
  type IRunnerTool,
  type IRunnerToolSnapshot,
  type IRunnerWorkspace,
  type NativeSessionPhase,
  type NativeShell,
  type ProjectManager,
  type RunAction,
  type RunDependencyGroup,
  type RunFailureCode,
  type RunStatus,
  type RunWarningCode,
  type RunnerManager,
} from '@/core/toolchain/toolchain.types';

export {
  CONSOLE_SHELLS,
  NATIVE_SESSION_PHASES,
  RUN_ACTIONS,
  RUN_DEPENDENCY_GROUPS,
  RUN_FAILURE_CODES,
  RUN_STATUSES,
  RUN_WARNING_CODES,
};
export type {
  ConsoleShell,
  IRunLogChunk,
  IRunLogPage,
  IRunnerCommand,
  IRunnerFileHandle,
  IRunnerFileIdentity,
  IRunnerFs,
  IRunnerInput,
  IRunnerInputDeps,
  IRunnerNpm10CompatSnapshot,
  IRunnerNpm10InstallCompat,
  IRunnerPackageSpec,
  IRunnerTool,
  IRunnerToolSnapshot,
  IRunnerWorkspace,
  NativeSessionPhase,
  NativeShell,
  RunAction,
  RunDependencyGroup,
  RunFailureCode,
  RunStatus,
  RunWarningCode,
  RunnerManager,
};
export interface IRunCommandResult {
  exitCode: number | null;
  signal: string | null;
}
export interface IRunRecoveryHold {
  active: boolean;
  reason: string;
  journalPath: string;
}
export interface IRunLatestHold {
  recoveryHold: IRunRecoveryHold;
  job: null;
}
export type RunLatestResult = IRunJob | IRunLatestHold;
export interface IRecoveryClearRequest {
  confirm: true;
}
export interface IRecoveryClearResult {
  cleared: boolean;
  recoveryHold: IRunRecoveryHold | null;
}
export interface INativeConsoleMeta {
  shell: ConsoleShell;
  generation: number;
  phase: NativeSessionPhase;
  available: boolean;
  sessionResult: IRunCommandResult | null;
}

export interface IRunRequest {
  path: string;
  action: RunAction;
  inputHash: string;
  requestId: string;
  package?: string;
  packages?: string[];
  dependencyGroup?: RunDependencyGroup;
  script?: string;
  consoleShell?: ConsoleShell;
}
export interface IRunStart {
  jobId: string;
  requestId: string;
  status: RunStatus;
}
export interface IRunnerScript {
  name: string;
  command: string;
  eligible: boolean;
}
export interface IRunnerContext {
  requestPath: string;
  path: string;
  scanId: string;
  inputHash: string;
  manager: ProjectManager;
  version: string | null;
  available: boolean;
  nativeConsoleAvailable?: boolean;
  recoveryHold?: IRunRecoveryHold | null;
  reason: RunFailureCode | null;
  scripts: IRunnerScript[];
  warnings: RunWarningCode[];
  workspace?: IRunnerWorkspace;
}
export interface IRunJob extends IRunStart {
  requestPath: string;
  path: string;
  scanId: string;
  action: RunAction;
  manager: ProjectManager;
  version: string | null;
  package: string | null;
  packages?: string[];
  dependencyGroup?: RunDependencyGroup;
  script: string | null;
  phase: 'preflight' | 'executing' | 'stopping' | 'finalizing' | 'done';
  startedAt: string;
  finishedAt: string | null;
  spawned: boolean;
  exitCode: number | null;
  signal: string | null;
  failureCode: RunFailureCode | null;
  stopReason: 'cancel' | 'timeout' | 'shutdown' | null;
  terminationVerified: boolean;
  mayHaveChanged: boolean;
  gateHeld: boolean;
  auditWritten: boolean;
  refreshRequired: boolean;
  warningCodes: RunWarningCode[];
  firstCursor: number;
  endCursor: number;
  droppedBytes: number;
  nativeSession?: INativeConsoleMeta | null;
  initialCommand?: IRunCommandResult | null;
  recoveryHold?: IRunRecoveryHold | null;
}
