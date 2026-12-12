import {
  AppException,
  ValidationException,
} from '@/common/exceptions/app.exception';
import { runnerFailure } from '@/core/toolchain/runner-tool';
import type { IActiveRun } from '@/npm-runner/execution/runner-outcome-classifier';
import type { INpmRunnerRuntime } from '@/npm-runner/interfaces/npm-runner.runtime';
import type {
  IRecoveryClearRequest,
  IRecoveryClearResult,
  IRunRecoveryHold,
} from '@/npm-runner/interfaces/npm-runner.types';

/**
 * Owns native-terminal startup recovery hold state, MutationGate hold tokens,
 * and audited manual clearRecovery() verification.
 */
export class RunnerRecoveryCoordinator {
  private recoveryHold: IRunRecoveryHold | null = null;
  private recoveryHoldToken: symbol | null = null;
  private recoveryReady: boolean;
  private clearingRecoveryInFlight = false;

  constructor(private readonly runtime: INpmRunnerRuntime) {
    this.recoveryReady = this.runtime.recovery === undefined;
  }

  hasRecoveryRuntime(): boolean {
    return this.runtime.recovery !== undefined;
  }

  getHoldCopy(): IRunRecoveryHold | null {
    return this.recoveryHold ? { ...this.recoveryHold } : null;
  }

  isBlockingActiveRun(active: IActiveRun): boolean {
    return (
      Boolean(this.recoveryHold?.active) ||
      active.token === this.recoveryHoldToken ||
      active.job.failureCode === 'RECOVERY_HOLD'
    );
  }

  isRecoveryToken(token: symbol): boolean {
    return token === this.recoveryHoldToken;
  }

  activateJournalRemovalHold(token: symbol): IRunRecoveryHold {
    this.recoveryHold = {
      active: true,
      reason: 'JOURNAL_REMOVAL_FAILED',
      journalPath: this.runtime.recovery!.journalPath,
    };
    this.recoveryHoldToken = token;
    return { ...this.recoveryHold };
  }

  assertReadyForStart(): void {
    if (!this.recoveryReady || this.recoveryHold?.active) {
      const hold: IRunRecoveryHold = this.recoveryHold
        ? { ...this.recoveryHold }
        : {
            active: true,
            reason: 'RECOVERY_LOADING',
            journalPath: this.runtime.recovery?.journalPath ?? '',
          };
      throw new AppException(
        409,
        'Native terminal recovery hold is active',
        'CONFLICT',
        {
          reason: 'RECOVERY_HOLD',
          recoveryHold: hold,
        },
      );
    }
  }

  async initializeOnStartup(): Promise<void> {
    if (!this.runtime.recovery) {
      this.recoveryReady = true;
      return;
    }
    let gateAcquisitionFailed = false;
    try {
      const startup = await this.runtime.recovery.evaluateOnStartup();
      if (startup.active) {
        this.recoveryHold = startup.hold
          ? { ...startup.hold }
          : {
              active: true,
              reason: startup.reason ?? 'UNRESOLVED_NATIVE_SESSION',
              journalPath:
                startup.journalPath ?? this.runtime.recovery.journalPath,
            };
        if (!this.recoveryHoldToken) {
          const token = this.runtime.gate.tryEnter();
          if (!token) {
            gateAcquisitionFailed = true;
            throw new AppException(
              500,
              'Failed to acquire startup recovery hold gate',
              'INTERNAL_SERVER_ERROR',
            );
          }
          this.recoveryHoldToken = token;
        }
      } else {
        this.recoveryHold = null;
      }
    } catch (error) {
      if (!this.recoveryHold) {
        this.recoveryHold = {
          active: true,
          reason: 'CORRUPT_OR_PARTIAL_JOURNAL',
          journalPath: this.runtime.recovery.journalPath,
        };
      }
      if (!this.recoveryHoldToken) {
        const token = this.runtime.gate.tryEnter();
        if (!token) {
          gateAcquisitionFailed = true;
          if (error instanceof AppException) throw error;
          throw new AppException(
            500,
            'Failed to acquire startup recovery hold gate',
            'INTERNAL_SERVER_ERROR',
          );
        }
        this.recoveryHoldToken = token;
      }
      if (error instanceof AppException) throw error;
    } finally {
      if (!gateAcquisitionFailed) {
        this.recoveryReady = true;
      }
    }
  }

  async clearRecovery(
    body: IRecoveryClearRequest,
    current: IActiveRun | null,
    closed: boolean,
  ): Promise<IRecoveryClearResult> {
    if (closed) {
      throw new AppException(
        503,
        'Runner is shutting down',
        'SERVICE_UNAVAILABLE',
      );
    }
    if (body.confirm !== true) {
      throw new ValidationException('confirm must be true');
    }
    if (
      current &&
      (current.job.status === 'running' ||
        current.job.status === 'stopping' ||
        (current.job.gateHeld && current.token !== this.recoveryHoldToken))
    ) {
      throw new AppException(
        409,
        'A command run is already active',
        'CONFLICT',
        {
          reason: 'RUNNING',
          jobId: current.job.jobId,
          requestPath: current.job.requestPath,
        },
      );
    }
    if (this.clearingRecoveryInFlight) {
      throw new AppException(
        409,
        'Recovery clear is already in progress',
        'CONFLICT',
        {
          reason: 'RECOVERY_HOLD',
          recoveryHold: this.recoveryHold
            ? { ...this.recoveryHold }
            : {
                active: true,
                reason: 'UNRESOLVED_NATIVE_SESSION',
                journalPath: this.runtime.recovery?.journalPath ?? '',
              },
        },
      );
    }
    const hold = this.recoveryHold;
    if (!hold?.active || !this.runtime.recovery) {
      return { cleared: false, recoveryHold: null };
    }
    this.clearingRecoveryInFlight = true;
    try {
      if (
        !this.runtime.audit.writeRecoveryIntent ||
        !this.runtime.audit.writeRecoveryResult
      ) {
        throw runnerFailure('AUDIT_WRITE_FAILED');
      }
      const operationId = this.runtime.uuid();
      try {
        await this.runtime.audit.writeRecoveryIntent(operationId, hold);
      } catch {
        throw runnerFailure('AUDIT_WRITE_FAILED');
      }
      const check = await this.runtime.recovery.verifyClearable();
      if (!check.clearable) {
        try {
          await this.runtime.audit.writeRecoveryResult(
            operationId,
            hold,
            'blocked',
            'RECOVERY_HOLD',
          );
        } catch {
          /* keep primary RECOVERY_HOLD conflict */
        }
        throw new AppException(
          409,
          'Native console processes may still be active; close them before clearing recovery hold',
          'CONFLICT',
          {
            reason: 'RECOVERY_HOLD',
            recoveryHold: { ...hold },
          },
        );
      }
      try {
        this.runtime.invalidation.clearDiskUsage();
        if (this.runtime.invalidation.staleAllAnalyses) {
          this.runtime.invalidation.staleAllAnalyses();
        } else if (current) {
          this.runtime.invalidation.staleAnalysis(current.job.path);
        }
      } catch {
        try {
          await this.runtime.audit.writeRecoveryResult(
            operationId,
            hold,
            'failed',
            'CACHE_INVALIDATION_FAILED',
          );
        } catch {
          /* preserve CACHE_INVALIDATION_FAILED */
        }
        throw runnerFailure('CACHE_INVALIDATION_FAILED');
      }
      try {
        await this.runtime.audit.writeRecoveryResult(
          operationId,
          hold,
          'cleared',
          null,
        );
      } catch {
        throw runnerFailure('AUDIT_WRITE_FAILED');
      }
      try {
        await this.runtime.recovery.removeMarkers();
      } catch {
        this.recoveryHold = {
          active: true,
          reason: 'JOURNAL_REMOVAL_FAILED',
          journalPath: this.runtime.recovery.journalPath,
        };
        throw new AppException(
          500,
          'Failed to remove native recovery journal marker',
          'INTERNAL_SERVER_ERROR',
        );
      }
      const token = this.recoveryHoldToken;
      this.recoveryHold = null;
      this.recoveryHoldToken = null;
      if (token) this.runtime.gate.leave(token);
      if (current && current.token === token) {
        current.job.gateHeld = false;
        current.job.recoveryHold = null;
      }
      return { cleared: true, recoveryHold: null };
    } finally {
      this.clearingRecoveryInFlight = false;
    }
  }
}
