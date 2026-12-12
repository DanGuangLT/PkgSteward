import {
  Inject,
  Injectable,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import {
  AppException,
  NotFoundException,
  ValidationException,
} from '@/common/exceptions/app.exception';
import { toComparable } from '@/common/utils/path.util';
import { readRunnerInput } from '@/core/toolchain/runner-input';
import { createRunLogStore } from '@/core/toolchain/runner-logs';
import { isRunnerScriptName } from '@/npm-runner/execution/runner-command';
import { RunnerLifecycleCoordinator } from '@/npm-runner/execution/runner-lifecycle-coordinator';
import type { IActiveRun } from '@/npm-runner/execution/runner-outcome-classifier';
import {
  NPM_RUNNER_RUNTIME,
  type INpmRunnerRuntime,
} from '@/npm-runner/interfaces/npm-runner.runtime';
import type {
  IRecoveryClearRequest,
  IRecoveryClearResult,
  IRunJob,
  IRunLogPage,
  IRunRequest,
  IRunStart,
  IRunnerContext,
  RunLatestResult,
} from '@/npm-runner/interfaces/npm-runner.types';
import { RunnerRecoveryCoordinator } from '@/npm-runner/native-session/runner-recovery-coordinator';

@Injectable()
export class NpmRunnerService implements OnModuleInit, OnModuleDestroy {
  private readonly recovery: RunnerRecoveryCoordinator;
  private readonly lifecycle: RunnerLifecycleCoordinator;
  private current: IActiveRun | null = null;
  private closed = false;

  constructor(
    @Inject(NPM_RUNNER_RUNTIME) private readonly runtime: INpmRunnerRuntime,
  ) {
    this.recovery = new RunnerRecoveryCoordinator(runtime);
    this.lifecycle = new RunnerLifecycleCoordinator(runtime, this.recovery);
  }

  async onModuleInit(): Promise<void> {
    await this.recovery.initializeOnStartup();
  }

  async context(path: string): Promise<IRunnerContext> {
    const [input, nativeConsoleAvailable] = await Promise.all([
      readRunnerInput(
        path,
        this.runtime.input.getScanSnapshot(),
        this.runtime.input,
      ),
      this.runtime.native
        ? this.runtime.native.capability()
        : Promise.resolve(false),
    ]);
    return {
      requestPath: input.requestPath,
      path: input.path,
      scanId: input.scanId,
      inputHash: input.inputHash,
      manager: input.manager,
      version: input.tool?.version ?? null,
      available: input.reason === null && input.tool !== null,
      nativeConsoleAvailable,
      recoveryHold: this.recovery.getHoldCopy(),
      reason: input.reason,
      scripts: input.manifest.scripts.map(({ name, command }) => ({
        name,
        command,
        eligible: isRunnerScriptName(name),
      })),
      warnings: [...input.warnings],
      workspace: { ...input.workspace },
    };
  }

  async start(input: IRunRequest): Promise<IRunStart> {
    if (this.closed) {
      throw new AppException(
        503,
        'Runner is shutting down',
        'SERVICE_UNAVAILABLE',
      );
    }
    this.recovery.assertReadyForStart();
    const retained = this.current;
    const consoleShell =
      input.consoleShell === undefined ? 'cmd' : input.consoleShell;
    if (consoleShell !== 'cmd' && consoleShell !== 'powershell') {
      throw new ValidationException('consoleShell must be cmd or powershell');
    }
    // Synchronous lexical comparison only; allowlist/realpath validation stays in preflight.
    const fingerprint = JSON.stringify([
      toComparable(input.path, this.runtime.input.platform),
      input.action,
      input.package ?? null,
      input.packages ?? null,
      input.dependencyGroup ?? null,
      input.script ?? null,
      input.inputHash,
      consoleShell,
    ]);
    if (retained?.job.requestId === input.requestId) {
      if (retained.fingerprint !== fingerprint) {
        throw new AppException(
          409,
          'Request ID was used with different input',
          'CONFLICT',
          {
            reason: 'REQUEST_MISMATCH',
            jobId: retained.job.jobId,
          },
        );
      }
      return Promise.resolve(this.startSnapshot(retained.job));
    }
    if (
      retained &&
      (retained.job.gateHeld ||
        retained.job.status === 'running' ||
        retained.job.status === 'stopping')
    ) {
      throw new AppException(
        409,
        'A command run is already active',
        'CONFLICT',
        {
          reason: 'RUNNING',
          jobId: retained.job.jobId,
          requestPath: retained.job.requestPath,
        },
      );
    }
    if (this.runtime.hasActiveReaders()) {
      throw new AppException(409, 'A reader is still active', 'CONFLICT', {
        reason: 'READERS_RUNNING',
      });
    }
    if (this.runtime.input.platform !== 'win32' || !this.runtime.processes) {
      throw new AppException(
        503,
        'Runner requires the Windows process adapter',
        'SERVICE_UNAVAILABLE',
      );
    }
    // No await between the reader predicates, gate acquisition and reservation.
    const token = this.runtime.gate.tryEnter();
    if (token === null) {
      throw new AppException(409, 'A mutation is already active', 'CONFLICT', {
        reason: 'RUNNING',
      });
    }
    let active: IActiveRun;
    try {
      const started = this.runtime.now();
      const jobId = this.runtime.uuid();
      const useNative = this.runtime.native !== undefined;
      const job: IRunJob = {
        jobId,
        requestId: input.requestId,
        requestPath: input.path,
        path: input.path,
        scanId: '',
        action: input.action,
        manager: 'unknown',
        version: null,
        package: input.package ?? null,
        ...(input.packages ? { packages: [...input.packages] } : {}),
        ...(input.dependencyGroup
          ? { dependencyGroup: input.dependencyGroup }
          : {}),
        script: input.script ?? null,
        status: 'running',
        phase: 'preflight',
        startedAt: started.toISOString(),
        finishedAt: null,
        spawned: false,
        exitCode: null,
        signal: null,
        failureCode: null,
        stopReason: null,
        terminationVerified: false,
        mayHaveChanged: false,
        gateHeld: true,
        auditWritten: false,
        refreshRequired: false,
        warningCodes: [],
        firstCursor: 0,
        endCursor: 0,
        droppedBytes: 0,
        ...(useNative
          ? {
              nativeSession: {
                shell: consoleShell,
                generation: 1,
                phase: 'starting' as const,
                available: true,
                sessionResult: null,
              },
              initialCommand: null,
            }
          : {}),
      };
      const logs = createRunLogStore({
        jobId,
        clock: {
          now: () => this.runtime.now().getTime(),
          setTimeout: (callback, ms) => this.runtime.setTimer(callback, ms),
          clearTimeout: (timer) =>
            this.runtime.clearTimer(timer as ReturnType<typeof setTimeout>),
        },
      });
      active = {
        job,
        request: { ...input, consoleShell },
        fingerprint,
        token,
        controller: new AbortController(),
        logs,
        useNative,
        native: null,
        nativeLaunched: false,
        nativeResult: null,
        initialOutcome: null,
        observedShellOpen: false,
        process: null,
        outcome: null,
        preflight: null,
        preflightDone: false,
        work: null,
        timer: null,
        acceptedAt: started.getTime(),
        runFailure: null,
        refreshed: false,
        diskCleared: false,
        analysisStaled: false,
        logsClosed: false,
        lastAudit: null,
      };
      this.current = active;
      if (!useNative) this.lifecycle.armDeadline(active);
    } catch (error) {
      this.current = retained;
      this.runtime.gate.leave(token);
      throw error;
    }
    const accepted = this.startSnapshot(active.job);
    active.preflight = this.lifecycle.preflight(active);
    return Promise.resolve(accepted);
  }

  latest(): RunLatestResult {
    if (this.current) return this.lifecycle.snapshot(this.current);
    const hold = this.recovery.getHoldCopy();
    if (hold?.active) {
      return { recoveryHold: hold, job: null };
    }
    throw new NotFoundException('Latest command run');
  }

  async clearRecovery(
    body: IRecoveryClearRequest,
  ): Promise<IRecoveryClearResult> {
    return this.recovery.clearRecovery(body, this.current, this.closed);
  }

  get(id: string): IRunJob {
    return this.lifecycle.snapshot(this.requireRun(id));
  }

  logs(id: string, cursor: number): IRunLogPage {
    const active = this.requireRun(id);
    if (
      !Number.isSafeInteger(cursor) ||
      cursor < 0 ||
      cursor > active.logs.endCursor
    ) {
      throw new ValidationException(
        'Log cursor must be a safe integer within the retained run',
      );
    }
    return active.logs.snapshot(cursor);
  }

  async cancel(id: string): Promise<IRunJob> {
    const active = this.requireRun(id);
    if (
      !active.job.gateHeld ||
      active.work ||
      this.recovery.isBlockingActiveRun(active)
    ) {
      return Promise.resolve(this.lifecycle.snapshot(active));
    }
    if (active.job.phase === 'done') {
      active.job.status = 'stopping';
      active.job.phase = 'stopping';
      this.lifecycle.queueFinalize(
        active,
        (active.useNative ? active.nativeLaunched : active.job.spawned) &&
          !active.job.terminationVerified,
      );
    } else {
      this.lifecycle.requestStop(active, 'cancel');
    }
    return Promise.resolve(this.lifecycle.snapshot(active));
  }

  async onModuleDestroy(): Promise<void> {
    this.closed = true;
    const active = this.current;
    if (!active || !active.job.gateHeld) return;
    if (!active.work) {
      if (this.recovery.isBlockingActiveRun(active)) {
        return;
      }
      if (active.job.phase === 'done') {
        this.lifecycle.queueFinalize(
          active,
          (active.useNative ? active.nativeLaunched : active.job.spawned) &&
            !active.job.terminationVerified,
        );
      } else {
        this.lifecycle.requestStop(active, 'shutdown');
      }
    }
    let budget: ReturnType<typeof setTimeout> | undefined;
    const completion = async () => {
      await active.preflight;
      await active.native?.settled;
      await active.work;
    };
    try {
      await Promise.race([
        completion(),
        new Promise<void>((resolve) => {
          budget = this.runtime.setTimer(resolve, 30_000);
        }),
      ]);
    } finally {
      if (budget !== undefined) this.runtime.clearTimer(budget);
    }
  }

  private startSnapshot(job: IRunJob): IRunStart {
    return { jobId: job.jobId, requestId: job.requestId, status: job.status };
  }

  private requireRun(id: string): IActiveRun {
    if (!this.current || this.current.job.jobId !== id) {
      throw new NotFoundException('Command run', id);
    }
    return this.current;
  }
}
