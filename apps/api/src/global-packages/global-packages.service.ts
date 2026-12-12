import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import {
  AppException,
  NotFoundException,
} from '@/common/exceptions/app.exception';
import { toWin32PathKey } from '@/common/utils/path.util';
import { canonicalJson } from '@/common/utils/structured-data.util';
import {
  EXTERNAL_ENDPOINTS,
  type IExternalEndpoints,
} from '@/config/external-endpoints';
import { readGlobalInventory } from '@/global-packages/discovery/global-inventory';
import { checkGlobalOutdated } from '@/global-packages/discovery/global-outdated-checker';
import {
  globalFail,
  GlobalStateReader,
} from '@/global-packages/discovery/global-state-reader';
import { GlobalJob } from '@/global-packages/execution/global-job';
import {
  GlobalMutationExecutor,
  type IActiveGlobal,
} from '@/global-packages/execution/global-mutation-executor';
import {
  GLOBAL_PACKAGES_RUNTIME,
  type IGlobalResolvedLocation,
  type IGlobalServiceRuntime,
} from '@/global-packages/interfaces/global-packages.runtime';
import type {
  GlobalJobKind,
  IGlobalActivityRequest,
  IGlobalExecuteRequest,
  IGlobalJob,
  IGlobalJobStart,
  IGlobalLogPage,
  IGlobalOutdatedRequest,
  IGlobalOutdatedResult,
  IGlobalPreviewRequest,
  IGlobalSnapshot,
  IGlobalVersionsRequest,
} from '@/global-packages/interfaces/global-packages.types';
import { isGlobalProtectedPackageName } from '@/global-packages/policy/global-policy';
import {
  createGlobalPreview,
  GlobalPreviewStore,
  validateGlobalConfirmation,
} from '@/global-packages/policy/global-preview';
import { GlobalRegistry } from '@/global-packages/registry/global-registry';

@Injectable()
export class GlobalPackagesService implements OnModuleDestroy {
  private readonly previews: GlobalPreviewStore;
  private readonly registry: GlobalRegistry;
  private readonly reader: GlobalStateReader;
  private readonly executor: GlobalMutationExecutor;
  private current: IActiveGlobal | null = null;
  private snapshot: IGlobalSnapshot | null = null;
  private closed = false;

  constructor(
    @Inject(GLOBAL_PACKAGES_RUNTIME)
    private readonly runtime: IGlobalServiceRuntime,
  ) {
    this.previews = new GlobalPreviewStore({
      now: () => runtime.now(),
      monotonicNow: () => runtime.monotonicNow(),
    });
    const liveEndpoints = () => this.liveEndpoints();
    this.registry = new GlobalRegistry(
      runtime.fetcher,
      undefined,
      liveEndpoints,
    );
    this.reader = new GlobalStateReader(runtime, this.registry, liveEndpoints);
    this.executor = new GlobalMutationExecutor({
      runtime,
      reader: this.reader,
      liveEndpoints,
      previews: this.previews,
      onSnapshotStale: () => {
        if (this.snapshot) this.snapshot.stale = true;
      },
    });
  }

  private liveEndpoints(): IExternalEndpoints {
    return this.runtime.getEndpoints?.() ?? EXTERNAL_ENDPOINTS;
  }

  getSnapshot(): IGlobalSnapshot | null {
    return structuredClone(this.snapshot);
  }

  inventory(input: IGlobalActivityRequest): Promise<IGlobalJobStart> {
    return this.admit('inventory', input);
  }

  versions(input: IGlobalVersionsRequest): Promise<IGlobalJobStart> {
    return this.admit('versions', input);
  }

  async outdated(
    input: IGlobalOutdatedRequest,
  ): Promise<IGlobalOutdatedResult> {
    this.assertOpen();
    this.assertWindows();
    return checkGlobalOutdated(input, this.snapshot, {
      runtime: this.runtime,
      registry: this.registry,
      reader: this.reader,
      liveEndpoints: () => this.liveEndpoints(),
    });
  }

  preview(input: IGlobalPreviewRequest): Promise<IGlobalJobStart> {
    return this.admit('preview', input);
  }

  async execute(input: IGlobalExecuteRequest): Promise<IGlobalJobStart> {
    this.assertOpen();
    // Only identity and consent are accepted; all execution facts stay server-side.
    const request: IGlobalExecuteRequest = structuredClone({
      requestId: input.requestId,
      previewId: input.previewId,
      confirm: input.confirm,
      acknowledgedRisks: input.acknowledgedRisks,
      confirmText: input.confirmText,
    });
    const fingerprint = canonicalJson({ kind: 'mutation', ...request });
    const replay = this.replay(request.requestId, fingerprint);
    if (replay) return await Promise.resolve(replay);
    this.assertSlot();
    if (
      this.current?.consumed &&
      this.current.activity.snapshot().previewId === request.previewId
    ) {
      throw globalFail('PREVIEW_CONSUMED');
    }
    const record = this.previews.get(request.previewId);
    // backend 4.0: wrong consent fails the request itself (400), before the gate; rechecked after refresh.
    validateGlobalConfirmation(record.preview, request);
    this.assertWindows();
    if (this.runtime.hasActiveReaders?.()) throw this.running();
    const token = this.runtime.gate.tryEnter();
    if (token === null) throw this.running();
    let active: IActiveGlobal;
    try {
      const preview = record.preview;
      active = this.reserve(
        'mutation',
        request.requestId,
        fingerprint,
        token,
        preview.previewId,
        {
          requestId: request.requestId,
          manager: preview.manager,
          package: preview.package,
          action: preview.action,
          ...(preview.requestedVersion === null
            ? {}
            : { targetVersion: preview.requestedVersion }),
        },
      );
      active.activity.update({
        managerVersion: preview.managerVersion,
        currentVersion: preview.currentVersion,
        targetVersion: preview.targetVersion,
      });
      active.facts = record.facts;
      active.location = record.facts.location as IGlobalResolvedLocation;
    } catch (error) {
      this.runtime.gate.leave(token);
      throw error;
    }
    const accepted = this.startSnapshot(active.activity);
    let preflightReady!: () => void;
    let preflightFailed!: (error: unknown) => void;
    active.preflight = new Promise<void>((resolve, reject) => {
      preflightReady = resolve;
      preflightFailed = reject;
    });
    // Direct service callers may only poll; HTTP observes this rejection separately.
    void active.preflight.catch(() => undefined);
    active.activity.run((activity) =>
      this.executor.executeMutationRun({
        active,
        record,
        request,
        activity,
        onPreflightReady: preflightReady,
        onPreflightFailed: preflightFailed,
      }),
    );
    return await Promise.resolve(accepted);
  }

  async waitForPreflight(id: string): Promise<void> {
    const active = this.requireJob(id);
    await active.preflight;
  }

  getLatest(): IGlobalJob | null {
    return this.current?.activity.snapshot() ?? null;
  }

  getJob(id: string): IGlobalJob {
    return this.requireJob(id).activity.snapshot();
  }

  getLogs(id: string, cursor: number): IGlobalLogPage {
    return this.requireJob(id).activity.logs(cursor);
  }

  async cancel(id: string): Promise<IGlobalJob> {
    const active = this.requireJob(id);
    const job = active.activity.snapshot();
    if (job.phase !== 'done') {
      active.cancelRequested = true;
      // Stop never waits for audit storage.
      active.activity.stop('cancel');
    } else if (
      job.gateHeld ||
      !job.terminationVerified ||
      (active.cancelRequested &&
        (!active.cancelIntent || active.cancelResult === null))
    ) {
      active.cancelRequested = true;
      void active.activity.retryCleanup();
    }
    return await Promise.resolve(active.activity.snapshot());
  }

  async onModuleDestroy(): Promise<void> {
    this.closed = true;
    const active = this.current;
    if (!active) return;
    const job = active.activity.snapshot();
    if (job.phase === 'done' && !job.gateHeld && job.terminationVerified) {
      return;
    }
    let work: Promise<void>;
    if (job.phase === 'done') work = active.activity.retryCleanup();
    else {
      active.activity.stop('shutdown');
      work = active.activity.settled();
    }
    let timer: unknown;
    try {
      await Promise.race([
        work,
        new Promise<void>((resolve) => {
          timer = this.runtime.setTimer(resolve, 30_000);
        }),
      ]);
    } finally {
      if (timer !== undefined) this.runtime.clearTimer(timer);
    }
  }

  private assertOpen(): void {
    if (this.closed) throw globalFail('SHUTDOWN', 503);
  }

  private assertWindows(): void {
    if (this.runtime.platform !== 'win32') {
      throw new AppException(
        503,
        'Global packages require Windows',
        'SERVICE_UNAVAILABLE',
      );
    }
  }

  private running(): AppException {
    const id = this.current?.activity.snapshot().jobId;
    return new AppException(
      409,
      'A global activity or mutation is active',
      'CONFLICT',
      {
        reason: 'RUNNING',
        ...(id ? { jobId: id } : {}),
      },
    );
  }

  private assertSlot(): void {
    const active = this.current;
    if (!active) return;
    const job = active.activity.snapshot();
    if (
      job.phase !== 'done' ||
      job.gateHeld ||
      !job.terminationVerified ||
      (active.cancelRequested &&
        (!active.cancelIntent || active.cancelResult === null))
    ) {
      throw this.running();
    }
  }

  private replay(
    requestId: string,
    fingerprint: string,
  ): IGlobalJobStart | null {
    const active = this.current;
    if (!active || active.activity.snapshot().requestId !== requestId) {
      return null;
    }
    if (active.fingerprint !== fingerprint) {
      throw globalFail('REQUEST_MISMATCH');
    }
    return this.startSnapshot(active.activity);
  }

  private requireJob(id: string): IActiveGlobal {
    if (!this.current || this.current.activity.snapshot().jobId !== id) {
      throw new NotFoundException('Global job', id);
    }
    return this.current;
  }

  private startSnapshot(activity: GlobalJob): IGlobalJobStart {
    const { jobId, requestId, previewId, status } = activity.snapshot();
    return { jobId, requestId, previewId, status };
  }

  private reserve(
    kind: GlobalJobKind,
    requestId: string,
    fingerprint: string,
    token: symbol | null,
    previewId?: string,
    request?: IGlobalPreviewRequest,
  ): IActiveGlobal {
    const activity = new GlobalJob(
      {
        kind,
        requestId,
        jobId: this.runtime.uuid(),
        previewId,
        request,
        gateHeld: token !== null,
      },
      {
        now: () => this.runtime.now(),
        monotonicNow: () => this.runtime.monotonicNow(),
        setTimer: (callback, ms) => this.runtime.setTimer(callback, ms),
        clearTimer: (handle) => this.runtime.clearTimer(handle),
        timeoutMs: this.runtime.timeoutMs,
        launch: (command, callbacks) => this.runtime.launch(command, callbacks),
        finalize: (job) => this.executor.finalize(active, job),
        verifyProbeTermination: () =>
          this.runtime.verifyProbeTermination?.() ?? Promise.resolve(false),
      },
    );
    const active: IActiveGlobal = {
      activity,
      fingerprint,
      token,
      location: null,
      facts: null,
      request: request ? structuredClone(request) : null,
      consumed: false,
      invalidated: false,
      refreshed: false,
      postcondition: false,
      lastAudit: null,
      cancelRequested: false,
      cancelIntent: false,
      cancelResult: null,
      preflight: null,
    };
    this.current = active;
    return active;
  }

  private async admit(
    kind: Exclude<GlobalJobKind, 'mutation'>,
    input:
      IGlobalActivityRequest | IGlobalVersionsRequest | IGlobalPreviewRequest,
  ): Promise<IGlobalJobStart> {
    this.assertOpen();
    const request = structuredClone(input);
    if (
      kind === 'preview' &&
      'manager' in request &&
      'package' in request &&
      ((request.manager === 'pnpm' && request.package === 'npm') ||
        ('action' in request &&
          request.action === 'install' &&
          isGlobalProtectedPackageName(request.package)))
    ) {
      throw globalFail('PROTECTED_PACKAGE', 403);
    }
    const fingerprint = canonicalJson({ kind, ...request });
    const replay = this.replay(request.requestId, fingerprint);
    if (replay) return await Promise.resolve(replay);
    this.assertSlot();
    this.assertWindows();
    const previewId = kind === 'preview' ? this.runtime.uuid() : undefined;
    const active = this.reserve(
      kind,
      request.requestId,
      fingerprint,
      null,
      previewId,
      kind === 'preview' ? (request as IGlobalPreviewRequest) : undefined,
    );
    const accepted = this.startSnapshot(active.activity);
    active.activity.run(async (activity) => {
      if (kind === 'inventory') {
        this.snapshot = await this.reader.refreshSnapshot(activity);
      } else if (kind === 'versions') {
        const versions = request as IGlobalVersionsRequest;
        const location = await this.reader.discover(versions.manager, activity);
        if (
          location.pnpm10?.missingDirectoryPaths.some(
            (path) => toWin32PathKey(path) === toWin32PathKey(location.binDir),
          )
        ) {
          await readGlobalInventory(location, {
            fs: this.runtime.fs,
            environment: this.runtime.environment,
            signal: activity.signal,
            spawn: this.reader.probeFor(activity),
            endpoints: this.liveEndpoints(),
          });
        }
        const policy = await this.reader.registryInput(
          location,
          { ...versions, action: 'change' },
          activity.signal,
        );
        activity.checkpoint();
        if (!this.reader.registryDecision(location, policy).changeAllowed) {
          throw globalFail('REGISTRY_CONFIG_UNSUPPORTED');
        }
        const result = await this.registry.getVersions(
          { ...policy, manager: versions.manager },
          activity.signal,
        );
        activity.checkpoint();
        activity.update({
          manager: versions.manager,
          managerVersion: location.tool.version,
          package: versions.package,
          versions: result,
        });
      } else {
        const facts = await this.reader.readFacts(active.request!, activity);
        activity.checkpoint();
        const preview = this.previews.put(
          createGlobalPreview(
            previewId!,
            active.request!,
            facts,
            this.runtime.now(),
          ),
          facts,
        );
        activity.update({
          preview,
          managerVersion: preview.managerVersion,
          currentVersion: preview.currentVersion,
          targetVersion: preview.targetVersion,
        });
      }
    });
    return await Promise.resolve(accepted);
  }
}
