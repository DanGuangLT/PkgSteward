import type { IProcessSnapshot } from '@/platform/interfaces/process-snapshot.interface';

export const WINDOWS_RUNNER_PROCESS = Symbol('WINDOWS_RUNNER_PROCESS');

export interface IRunnerProcessIdentity {
  pid: number;
  creationTime: string;
}

export type RunnerIdentityResult =
  { status: 'ok'; identity: IRunnerProcessIdentity } | { status: 'unknown' };

export type RunnerTreeResult =
  | { status: 'ok'; identities: IRunnerProcessIdentity[] }
  | { status: 'unknown' };

export type RunnerStopOutcome = 'verified' | 'unconfirmed';
export type RunnerStopAttempt = 'attempted' | 'unconfirmed';

export interface IWindowsRunnerProcess {
  capture(rootPid: number): Promise<RunnerIdentityResult>;
  descendants(
    root: IRunnerProcessIdentity,
    tracked?: readonly IRunnerProcessIdentity[],
  ): Promise<RunnerTreeResult>;
  /** A helper exit is not verification; caller must still call verifyGone. */
  stopTree(
    root: IRunnerProcessIdentity,
    tracked: readonly IRunnerProcessIdentity[],
  ): Promise<RunnerStopAttempt>;
  verifyGone(
    tracked: readonly IRunnerProcessIdentity[],
  ): Promise<RunnerStopOutcome>;
}

export interface IWindowsRunnerProcessDeps {
  snapshot: IProcessSnapshot;
  /** Already validated environment value; adapter still refuses non-local paths. */
  systemRoot: string | undefined;
  now(): number;
  sleep(delayMs: number): Promise<void>;
}
