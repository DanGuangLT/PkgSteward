import {
  buildInteractiveShellEnv,
  buildRunnerEnvironment,
} from '@/core/toolchain/runner-environment';
import {
  readRunnerInput,
  revalidateRunnerInput,
} from '@/core/toolchain/runner-input';
import type {
  IRunProcess,
  IRunProcessExit,
} from '@/core/toolchain/runner-process';
import { runnerFailure } from '@/core/toolchain/runner-tool';
import { buildRunCommand } from '@/npm-runner/execution/runner-command';
import {
  applyInputMetadata,
  auditRunState,
  classifyNativeRun,
  classifyStandardRun,
  extractRunnerFailureCode,
  mapNativePhase,
  NATIVE_PHASE_RANK,
  type IActiveRun,
} from '@/npm-runner/execution/runner-outcome-classifier';
import type { INpmRunnerRuntime } from '@/npm-runner/interfaces/npm-runner.runtime';
import type {
  IRunJob,
  IRunnerInput,
  IRunnerInputDeps,
} from '@/npm-runner/interfaces/npm-runner.types';
import type { INativeExitOutcome } from '@/npm-runner/native-session/native-console-supervisor';
import type { INativeInitCommand } from '@/npm-runner/native-session/native-protocol';
import type {
  INativeSessionResult,
  INativeSessionSnapshot,
} from '@/npm-runner/native-session/native-session';
import type { RunnerRecoveryCoordinator } from '@/npm-runner/native-session/runner-recovery-coordinator';

const MAX_TIMER_MS = 2 ** 31 - 1;

/**
 * Coordinates individual command run preflight, native/process execution,
 * deadline timers, stop/cancel handling, cache invalidation, audit write, and gate release.
 */
export class RunnerLifecycleCoordinator {
  constructor(
    private readonly runtime: INpmRunnerRuntime,
    private readonly recovery: RunnerRecoveryCoordinator,
  ) {}

  snapshot(active: IActiveRun): IRunJob {
    this.syncLogs(active);
    const hold = this.recovery.getHoldCopy();
    if (
      active.useNative ||
      hold !== null ||
      this.recovery.hasRecoveryRuntime()
    ) {
      active.job.recoveryHold = hold;
    }
    return structuredClone(active.job);
  }

  syncLogs(active: IActiveRun): void {
    active.job.firstCursor = active.logs.firstCursor;
    active.job.endCursor = active.logs.endCursor;
    active.job.droppedBytes = active.logs.droppedBytes;
    active.job.warningCodes = [
      ...new Set([...active.job.warningCodes, ...active.logs.warningCodes]),
    ];
  }

  armDeadline(active: IActiveRun): void {
    const timeout = this.runtime.timeoutMs;
    if (typeof timeout !== 'number' || !Number.isFinite(timeout)) return;
    const schedule = () => {
      const remaining =
        timeout - (this.runtime.now().getTime() - active.acceptedAt);
      if (remaining <= 0) {
        this.requestStop(active, 'timeout');
        return;
      }
      active.timer = this.runtime.setTimer(
        () => {
          active.timer = null;
          if (
            active.job.phase !== 'done' &&
            active.job.phase !== 'finalizing'
          ) {
            schedule();
          }
        },
        Math.min(remaining, MAX_TIMER_MS),
      );
    };
    schedule();
  }

  clearDeadline(active: IActiveRun): void {
    if (active.timer !== null) this.runtime.clearTimer(active.timer);
    active.timer = null;
  }

  async preflight(active: IActiveRun): Promise<void> {
    const deps: IRunnerInputDeps = {
      ...this.runtime.input,
      signal: active.controller.signal,
    };
    try {
      const scan = deps.getScanSnapshot();
      if (scan) active.job.scanId = scan.scanId;
      const input = await readRunnerInput(active.request.path, scan, deps);
      deps.signal.throwIfAborted();
      applyInputMetadata(active, input);
      if (input.inputHash !== active.request.inputHash) {
        throw runnerFailure('INPUT_CHANGED');
      }
      const command = buildRunCommand(input, active.request);
      if (!input.tool) throw runnerFailure('TOOL_NOT_FOUND');
      const env = buildRunnerEnvironment(
        this.runtime.env,
        input.tool,
        command.manager,
        active.request.action,
      );
      if (active.useNative) {
        await this.preflightNative(active, deps, command, env, input);
        return;
      }
      try {
        await this.runtime.audit.writeIntent(this.snapshot(active));
      } catch {
        throw runnerFailure('AUDIT_WRITE_FAILED');
      }
      deps.signal.throwIfAborted();
      const revalidated = await revalidateRunnerInput(
        input,
        active.request.inputHash,
        deps,
      );
      deps.signal.throwIfAborted();
      applyInputMetadata(active, revalidated);
      active.job.phase = 'executing';
      try {
        const proc: IRunProcess = this.runtime.launch(command, env, {
          signal: deps.signal,
          onOutput: (stream, bytes) => {
            active.job.spawned = active.job.mayHaveChanged = true;
            active.logs.append(stream, bytes);
          },
          onExit: (result) => this.acceptExit(active, result),
        });
        active.process = proc;
        if (proc.pid !== null && proc.pid > 0) {
          active.job.spawned = active.job.mayHaveChanged = true;
        }
        void proc.settled.then(
          (result) => this.acceptExit(active, result),
          () =>
            this.acceptExit(active, {
              exitCode: null,
              signal: null,
              failureCode: active.job.spawned
                ? 'COMMAND_FAILED'
                : 'SPAWN_FAILED',
              termination: active.job.spawned ? 'unconfirmed' : 'verified',
              outputTruncated: true,
            }),
        );
      } catch {
        active.runFailure = 'SPAWN_FAILED';
      }
    } catch (error: unknown) {
      if (!active.job.stopReason) {
        active.runFailure = extractRunnerFailureCode(error);
      }
    } finally {
      active.preflightDone = true;
      if (active.useNative) {
        if (
          (!active.native || active.nativeResult) &&
          !active.work &&
          (active.nativeResult ||
            active.runFailure !== null ||
            active.job.stopReason !== null)
        ) {
          this.queueFinalize(active, false);
        }
      } else if (!active.process || active.outcome || active.job.stopReason) {
        this.queueFinalize(
          active,
          active.job.stopReason !== null && active.process !== null,
        );
      }
    }
  }

  requestStop(
    active: IActiveRun,
    reason: NonNullable<IRunJob['stopReason']>,
  ): void {
    if (
      active.job.phase === 'done' ||
      active.job.phase === 'finalizing' ||
      active.work ||
      (active.job.phase === 'stopping' && active.native !== null)
    ) {
      return;
    }
    active.job.stopReason ??= reason;
    active.job.status = 'stopping';
    active.job.phase = 'stopping';
    if (active.job.nativeSession && !active.nativeResult) {
      active.job.nativeSession.phase = 'stopping';
    }
    this.clearDeadline(active);
    active.controller.abort();
    if (active.native) {
      void active.native.stop(
        reason === 'shutdown'
          ? 'parent_exit'
          : reason === 'timeout'
            ? 'initial_timeout'
            : 'user_stop',
      );
      return;
    }
    if (active.preflightDone) {
      this.queueFinalize(active, active.process !== null);
    }
  }

  queueFinalize(active: IActiveRun, stop: boolean): void {
    if (active.work || !active.job.gateHeld) return;
    active.work = Promise.resolve()
      .then(() => this.finalize(active, stop))
      .catch(() => {
        // Fail closed; never release an unacknowledged cleanup or expose raw errors.
        active.job.failureCode = 'INTERNAL_SERVER_ERROR';
        active.job.status =
          (active.job.spawned || active.nativeLaunched) &&
          !active.job.terminationVerified
            ? 'termination_failed'
            : 'failed';
        active.job.auditWritten = false;
        active.job.phase = 'done';
        active.job.finishedAt = this.runtime.now().toISOString();
        this.clearDeadline(active);
      })
      .finally(() => {
        active.work = null;
      });
  }

  private async preflightNative(
    active: IActiveRun,
    deps: IRunnerInputDeps,
    command: ReturnType<typeof buildRunCommand>,
    env: NodeJS.ProcessEnv,
    initialInput: IRunnerInput,
  ): Promise<void> {
    const native = this.runtime.native!;
    const shell = active.request.consoleShell ?? 'cmd';
    const nativePreflight = await native.preflight(shell);
    deps.signal.throwIfAborted();
    if (nativePreflight.status !== 'ok') {
      if (active.job.nativeSession) active.job.nativeSession.available = false;
      throw runnerFailure('NATIVE_CONSOLE_UNAVAILABLE');
    }
    const shellEnv = buildInteractiveShellEnv(this.runtime.env);
    let currentInput = await revalidateRunnerInput(
      initialInput,
      active.request.inputHash,
      deps,
    );
    deps.signal.throwIfAborted();
    applyInputMetadata(active, currentInput);
    const init: INativeInitCommand = {
      jobId: active.job.jobId,
      generation: 1,
      type: 'init',
      initialFile: command.file,
      initialArgs: [...command.args],
      cwd: currentInput.path,
      env,
      shell: nativePreflight.value.shell,
      shellFile: nativePreflight.value.shellFile,
      shellArgs: [...nativePreflight.value.shellArgs],
      shellEnv,
    };
    const session = native.createSession({
      identity: { jobId: active.job.jobId, generation: 1 },
      fingerprint: active.fingerprint,
      preflight: nativePreflight.value,
      init,
      initialTimeoutMs: this.runtime.timeoutMs,
      writeIntent: async () => {
        try {
          await this.runtime.audit.writeIntent(this.snapshot(active));
        } catch {
          active.runFailure ??= 'AUDIT_WRITE_FAILED';
          throw runnerFailure('AUDIT_WRITE_FAILED');
        }
      },
      beforeInit: async () => {
        try {
          deps.signal.throwIfAborted();
          const latest = await revalidateRunnerInput(
            currentInput,
            active.request.inputHash,
            deps,
          );
          deps.signal.throwIfAborted();
          applyInputMetadata(active, latest);
          currentInput = latest;
        } catch (error: unknown) {
          if (!active.job.stopReason && !active.runFailure) {
            active.runFailure = extractRunnerFailureCode(error);
          }
          throw error;
        }
      },
      callbacks: {
        onState: (snap) => this.acceptNativeState(active, snap),
        onInitSent: () => {
          active.job.mayHaveChanged = true;
        },
        onInitialSpawned: () => {
          active.job.spawned = true;
          active.job.mayHaveChanged = true;
        },
        onInitialOutcome: (outcome) =>
          this.acceptNativeInitialOutcome(active, outcome),
        onSettled: (result) => this.acceptNativeSettled(active, result),
      },
    });
    active.native = session;
    active.job.phase = active.job.stopReason ? 'stopping' : 'executing';
    void session.settled.then(
      (result) => this.acceptNativeSettled(active, result),
      () =>
        this.acceptNativeSettled(active, {
          phase: 'lost',
          termination: 'start_failed',
          initialOutcome: active.initialOutcome,
          sessionOutcome: null,
          cleanupVerified: false,
        }),
    );
    if (active.job.stopReason !== null || deps.signal.aborted) {
      const stopReason =
        active.job.stopReason === 'shutdown'
          ? 'parent_exit'
          : active.job.stopReason === 'timeout'
            ? 'initial_timeout'
            : 'user_stop';
      void session.stop(stopReason);
    } else {
      active.nativeLaunched = true;
      void session.start();
    }
  }

  private acceptNativeState(
    active: IActiveRun,
    snap: INativeSessionSnapshot,
  ): void {
    if (snap.phase === 'shell_running') active.observedShellOpen = true;
    if (snap.identities.initial) {
      active.job.spawned = true;
      active.job.mayHaveChanged = true;
    }
    if (snap.initialOutcome) {
      active.initialOutcome = { ...snap.initialOutcome };
      active.job.initialCommand = { ...snap.initialOutcome };
      active.job.exitCode = snap.initialOutcome.exitCode;
      active.job.signal = snap.initialOutcome.signal;
    }
    if (active.job.nativeSession && !active.nativeResult) {
      const nextPhase = mapNativePhase(snap.phase);
      const currentPhase = active.job.nativeSession.phase;
      if (
        NATIVE_PHASE_RANK[nextPhase] > NATIVE_PHASE_RANK[currentPhase] &&
        (!active.job.stopReason || NATIVE_PHASE_RANK[nextPhase] >= 4)
      ) {
        active.job.nativeSession.phase = nextPhase;
      }
      if (snap.sessionOutcome) {
        active.job.nativeSession.sessionResult = { ...snap.sessionOutcome };
      }
    }
  }

  private acceptNativeInitialOutcome(
    active: IActiveRun,
    outcome: INativeExitOutcome,
  ): void {
    active.initialOutcome = { ...outcome };
    active.job.initialCommand = { ...outcome };
    active.job.exitCode = outcome.exitCode;
    active.job.signal = outcome.signal;
    if (
      active.job.nativeSession &&
      !active.nativeResult &&
      (active.job.nativeSession.phase === 'starting' ||
        active.job.nativeSession.phase === 'initial_running')
    ) {
      active.job.nativeSession.phase = 'initial_finished';
    }
    if (outcome.exitCode !== 0 || outcome.signal !== null) {
      active.runFailure ??= 'COMMAND_FAILED';
    }
  }

  private acceptNativeSettled(
    active: IActiveRun,
    result: INativeSessionResult,
  ): void {
    if (active.nativeResult) return;
    active.nativeResult = result;
    const job = active.job;
    if (result.initialOutcome) {
      active.initialOutcome = { ...result.initialOutcome };
      job.initialCommand = { ...result.initialOutcome };
      job.exitCode = result.initialOutcome.exitCode;
      job.signal = result.initialOutcome.signal;
      if (
        result.initialOutcome.exitCode !== 0 ||
        result.initialOutcome.signal !== null
      ) {
        active.runFailure ??= 'COMMAND_FAILED';
      }
    }
    if (job.nativeSession) {
      job.nativeSession.phase = result.phase;
      job.nativeSession.sessionResult = result.sessionOutcome
        ? { ...result.sessionOutcome }
        : null;
    }
    if (result.termination === 'initial_timeout') job.stopReason ??= 'timeout';
    else if (result.termination === 'user_stop') job.stopReason ??= 'cancel';
    else if (result.termination === 'parent_exit') {
      job.stopReason ??= 'shutdown';
    }
    job.terminationVerified = result.cleanupVerified;
    if (active.preflightDone) this.queueFinalize(active, false);
  }

  private acceptExit(active: IActiveRun, outcome: IRunProcessExit): void {
    if (active.outcome) return;
    active.outcome = outcome;
    active.job.exitCode = outcome.exitCode;
    active.job.signal = outcome.signal;
    if (outcome.failureCode !== 'SPAWN_FAILED') {
      active.job.spawned = active.job.mayHaveChanged = true;
    }
    active.job.terminationVerified = outcome.termination === 'verified';
    active.runFailure =
      outcome.failureCode ?? (outcome.exitCode === 0 ? null : 'COMMAND_FAILED');
    if (outcome.outputTruncated) {
      active.job.warningCodes.push('OUTPUT_TRUNCATED');
    }
    if (active.preflightDone) this.queueFinalize(active, false);
  }

  private async finalize(active: IActiveRun, stop: boolean): Promise<void> {
    const job = active.job;
    job.phase = 'finalizing';
    this.clearDeadline(active);
    if (active.useNative) {
      if (
        stop &&
        active.native?.retryCleanup &&
        active.nativeLaunched &&
        !job.terminationVerified
      ) {
        try {
          const retried = await active.native.retryCleanup();
          active.nativeResult = retried;
          if (job.nativeSession) {
            job.nativeSession = {
              ...job.nativeSession,
              phase: retried.phase,
            };
          }
          job.terminationVerified =
            retried.cleanupVerified &&
            retried.termination !== 'termination_unconfirmed';
        } catch {
          job.terminationVerified = false;
        }
        if (job.terminationVerified) {
          // Mutations may have continued after an earlier unconfirmed cleanup.
          active.refreshed = active.diskCleared = active.analysisStaled = false;
        }
      }
      if (!active.nativeLaunched) job.terminationVerified = true;
      classifyNativeRun(active);
    } else {
      if (stop && active.process && !job.terminationVerified) {
        try {
          const verified = await active.process.stop();
          job.terminationVerified = verified === 'verified';
        } catch {
          job.terminationVerified = false;
        }
        if (job.terminationVerified) {
          // Mutations may have continued after an earlier unconfirmed stop.
          active.refreshed = active.diskCleared = active.analysisStaled = false;
        }
      }
      if (!job.spawned) job.terminationVerified = true;
      classifyStandardRun(active);
    }
    if (!active.logsClosed) {
      active.logs.flush(true);
      active.logsClosed = true;
    }
    this.syncLogs(active);
    const needsInvalidation = active.useNative
      ? job.mayHaveChanged || active.observedShellOpen
      : job.spawned;
    if (needsInvalidation) {
      if (!active.refreshed) {
        try {
          await this.runtime.invalidation.refreshProject(job.path);
          active.refreshed = true;
        } catch {
          /* Retry explicitly. */
        }
      }
      if (!active.diskCleared) {
        try {
          this.runtime.invalidation.clearDiskUsage();
          active.diskCleared = true;
        } catch {
          /* Try the other invalidators. */
        }
      }
      if (!active.analysisStaled) {
        try {
          if (active.useNative && this.runtime.invalidation.staleAllAnalyses) {
            this.runtime.invalidation.staleAllAnalyses();
          } else {
            this.runtime.invalidation.staleAnalysis(job.path);
          }
          active.analysisStaled = true;
        } catch {
          /* Audit the incomplete cleanup. */
        }
      }
    }
    const invalidationFailed =
      needsInvalidation &&
      !(active.refreshed && active.diskCleared && active.analysisStaled);
    job.refreshRequired = active.useNative
      ? needsInvalidation
      : invalidationFailed;
    if (invalidationFailed && job.failureCode === null) {
      job.failureCode = 'CACHE_INVALIDATION_FAILED';
      job.status = 'failed';
    }
    const audit = auditRunState(job);
    if (!job.auditWritten || active.lastAudit !== audit) {
      job.auditWritten = false;
      try {
        await this.runtime.audit.writeResult(this.snapshot(active));
        job.auditWritten = true;
        active.lastAudit = audit;
      } catch {
        job.failureCode = 'AUDIT_WRITE_FAILED';
        if (job.status === 'completed') job.status = 'failed';
      }
    }
    const terminationOk = active.useNative
      ? job.terminationVerified
      : !job.spawned || job.terminationVerified;
    if (terminationOk && !invalidationFailed && job.auditWritten) {
      if (active.useNative && this.runtime.recovery) {
        try {
          await this.runtime.recovery.removeMarkers({
            jobId: job.jobId,
            generation: 1,
          });
          this.runtime.gate.leave(active.token);
          job.gateHeld = false;
        } catch {
          job.recoveryHold = this.recovery.activateJournalRemovalHold(
            active.token,
          );
          job.failureCode = 'RECOVERY_HOLD';
          if (job.status === 'completed') job.status = 'failed';
        }
      } else {
        this.runtime.gate.leave(active.token);
        job.gateHeld = false;
      }
    }
    job.phase = 'done';
    job.finishedAt = this.runtime.now().toISOString();
  }
}
