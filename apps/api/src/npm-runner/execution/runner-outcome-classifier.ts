import type { IRunLogStore } from '@/core/toolchain/runner-logs';
import type {
  IRunProcess,
  IRunProcessExit,
} from '@/core/toolchain/runner-process';
import {
  RUN_FAILURE_CODES,
  type IRunJob,
  type IRunRequest,
  type IRunnerInput,
  type NativeSessionPhase,
  type RunFailureCode,
} from '@/npm-runner/interfaces/npm-runner.types';
import type { INativeExitOutcome } from '@/npm-runner/native-session/native-console-supervisor';
import type {
  INativeSession,
  INativeSessionResult,
  NativeSessionPhase as InternalNativePhase,
} from '@/npm-runner/native-session/native-session';

export interface IActiveRun {
  job: IRunJob;
  request: IRunRequest;
  fingerprint: string;
  token: symbol;
  controller: AbortController;
  logs: IRunLogStore;
  useNative: boolean;
  native: INativeSession | null;
  nativeLaunched: boolean;
  nativeResult: INativeSessionResult | null;
  initialOutcome: INativeExitOutcome | null;
  observedShellOpen: boolean;
  process: IRunProcess | null;
  outcome: IRunProcessExit | null;
  preflight: Promise<void> | null;
  preflightDone: boolean;
  work: Promise<void> | null;
  timer: ReturnType<typeof setTimeout> | null;
  acceptedAt: number;
  runFailure: RunFailureCode | null;
  refreshed: boolean;
  diskCleared: boolean;
  analysisStaled: boolean;
  logsClosed: boolean;
  lastAudit: string | null;
}

export const NATIVE_PHASE_RANK: Readonly<Record<NativeSessionPhase, number>> = {
  starting: 0,
  initial_running: 1,
  initial_finished: 2,
  shell_open: 3,
  stopping: 4,
  closed: 5,
  lost: 5,
};

export const mapNativePhase = (
  phase: InternalNativePhase,
): NativeSessionPhase => {
  switch (phase) {
    case 'launching':
    case 'supervisor_ready':
    case 'bridge_starting':
    case 'bridge_ready':
      return 'starting';
    case 'initial_running':
      return 'initial_running';
    case 'initial_finished':
    case 'shell_starting':
      return 'initial_finished';
    case 'shell_running':
      return 'shell_open';
    case 'stopping':
      return 'stopping';
    case 'closed':
      return 'closed';
    case 'lost':
      return 'lost';
  }
};

export const auditRunState = (job: IRunJob): string =>
  JSON.stringify({
    status: job.status,
    exitCode: job.exitCode,
    signal: job.signal,
    spawned: job.spawned,
    terminationVerified: job.terminationVerified,
    mayHaveChanged: job.mayHaveChanged,
    refreshRequired: job.refreshRequired,
  });

export function applyInputMetadata(
  active: IActiveRun,
  input: IRunnerInput,
): void {
  Object.assign(active.job, {
    path: input.path,
    scanId: input.scanId,
    manager: input.manager,
    version: input.tool?.version ?? null,
  });
  active.job.warningCodes = [
    ...new Set([...active.job.warningCodes, ...input.warnings]),
  ];
}

export function extractRunnerFailureCode(error: unknown): RunFailureCode {
  const details: unknown =
    error !== null && typeof error === 'object' && 'details' in error
      ? error.details
      : undefined;
  const reason =
    details !== null && typeof details === 'object' && 'reason' in details
      ? details.reason
      : undefined;
  return (
    RUN_FAILURE_CODES.find((code) => code === reason) ?? 'INTERNAL_SERVER_ERROR'
  );
}

export function classifyNativeRun(active: IActiveRun): void {
  const job = active.job;
  const result = active.nativeResult;
  if (
    !job.terminationVerified ||
    result?.termination === 'termination_unconfirmed'
  ) {
    job.status = 'termination_failed';
    job.failureCode = 'TERMINATION_UNCONFIRMED';
    return;
  }
  if (
    job.stopReason ||
    result?.termination === 'user_stop' ||
    result?.termination === 'initial_timeout' ||
    result?.termination === 'parent_exit'
  ) {
    const reason =
      job.stopReason ??
      (result?.termination === 'initial_timeout'
        ? 'timeout'
        : result?.termination === 'parent_exit'
          ? 'shutdown'
          : 'cancel');
    job.stopReason = reason;
    job.status = reason === 'timeout' ? 'timed_out' : 'cancelled';
    job.failureCode =
      reason === 'timeout'
        ? 'TIMED_OUT'
        : reason === 'shutdown'
          ? 'SHUTDOWN'
          : 'CANCELLED';
    return;
  }
  if (!result) {
    job.status = 'failed';
    job.failureCode = active.runFailure ?? 'INTERNAL_SERVER_ERROR';
    return;
  }
  switch (result.termination) {
    case 'protocol_error':
      job.status = 'failed';
      job.failureCode = 'NATIVE_PROTOCOL_ERROR';
      return;
    case 'handshake_timeout':
      job.status = 'timed_out';
      job.failureCode = 'TIMED_OUT';
      return;
    case 'ipc_lost':
      job.status = 'failed';
      job.failureCode = 'SESSION_INTERRUPTED';
      return;
    case 'journal_failed':
      job.status = 'failed';
      job.failureCode = 'INTERNAL_SERVER_ERROR';
      return;
    case 'start_failed':
      job.status = 'failed';
      job.failureCode = active.runFailure ?? 'SPAWN_FAILED';
      return;
    case 'window_closed':
    case 'session_exit': {
      const outcome = result.initialOutcome ?? active.initialOutcome;
      if (!active.observedShellOpen || result.phase !== 'closed' || !outcome) {
        job.status = 'failed';
        job.failureCode = 'SESSION_INTERRUPTED';
        return;
      }
      if (outcome.exitCode === 0 && outcome.signal === null) {
        job.status = 'completed';
        job.failureCode = null;
      } else {
        job.status = 'failed';
        job.failureCode = active.runFailure ?? 'COMMAND_FAILED';
      }
      return;
    }
  }
}

export function classifyStandardRun(active: IActiveRun): void {
  const job = active.job;
  if (job.spawned && !job.terminationVerified) {
    job.status = 'termination_failed';
    job.failureCode = 'TERMINATION_UNCONFIRMED';
  } else if (job.stopReason) {
    job.status = job.stopReason === 'timeout' ? 'timed_out' : 'cancelled';
    job.failureCode =
      job.stopReason === 'timeout'
        ? 'TIMED_OUT'
        : job.stopReason === 'shutdown'
          ? 'SHUTDOWN'
          : 'CANCELLED';
  } else if (active.runFailure) {
    job.status = 'failed';
    job.failureCode = active.runFailure;
  } else {
    job.status = 'completed';
    job.failureCode = null;
  }
}
