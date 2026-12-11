import type {
  IRunnerFileIdentity,
  IRunnerFs,
  NativeShell,
} from '@/core/toolchain/toolchain.types';
import type { IProcessSnapshot } from '@/platform/interfaces/process-snapshot.interface';
import type {
  IWindowsRunnerProcess,
  RunnerStopAttempt,
  RunnerStopOutcome,
} from '@/platform/interfaces/runner-process.interface';

export const WINDOWS_NATIVE_CONSOLE_FACTORY = Symbol(
  'WINDOWS_NATIVE_CONSOLE_FACTORY',
);

export interface INativeProcessIdentity {
  pid: number;
  creationTime: string;
  executablePath: string;
  parentPid: number;
}

export interface INativeConsolePreflight {
  execPath: string;
  supervisorFile: string;
  bridgeFile: string;
  shell: NativeShell;
  shellFile: string;
  shellArgs: string[];
  systemRoot: string;
  files: IRunnerFileIdentity[];
}

export type NativePreflightResult =
  { status: 'ok'; value: INativeConsolePreflight } | { status: 'unavailable' };

export type NativeIdentityResult =
  { status: 'ok'; identity: INativeProcessIdentity } | { status: 'unknown' };

export type NativeTreeResult =
  | { status: 'ok'; identities: INativeProcessIdentity[] }
  | { status: 'unknown' };

export interface IWindowsNativeConsole {
  /** Base runtime capability; selected shell availability is checked at start. */
  capability(): Promise<boolean>;
  preflight(shell: NativeShell): Promise<NativePreflightResult>;
  revalidate(value: INativeConsolePreflight): Promise<boolean>;
  capture(
    pid: number,
    expectedFile: string,
    parentPid: number,
  ): Promise<NativeIdentityResult>;
  descendants(
    liveSeeds: readonly INativeProcessIdentity[],
    tracked: readonly INativeProcessIdentity[],
  ): Promise<NativeTreeResult>;
  stopTree(
    liveSeeds: readonly INativeProcessIdentity[],
    tracked: readonly INativeProcessIdentity[],
  ): Promise<RunnerStopAttempt>;
  verifyGone(
    identities: readonly INativeProcessIdentity[],
  ): Promise<RunnerStopOutcome>;
}

export interface IWindowsNativeConsoleDeps {
  fs: IRunnerFs;
  snapshot: IProcessSnapshot;
  processes: IWindowsRunnerProcess;
  platform: string;
  execPath: string;
  systemRoot: string | undefined;
  /** Canonical installed API package root, containing dist/. */
  appInstallDir: string;
}

export type WindowsNativeConsoleFactory = (
  deps: IWindowsNativeConsoleDeps,
) => IWindowsNativeConsole;
