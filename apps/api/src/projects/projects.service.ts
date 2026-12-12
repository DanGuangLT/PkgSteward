import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DomainEventsService } from '@/core/events/domain-events.service';
import {
  AppException,
  NotFoundException,
} from '@/common/exceptions/app.exception';
import {
  isSameOrInside,
  pathApi,
  toComparable,
} from '@/common/utils/path.util';
import type { IProjectsRuntime } from '@/projects/interfaces/projects.runtime';
import type { IProjectsService } from '@/projects/interfaces/projects.service.interface';
import type {
  AnalysisStatus,
  IProjectAnalysisJob,
  IProjectAnalysisStart,
  IProjectDetail,
  IProjectInput,
  ProjectAnalysisCode,
  ProjectScanSnapshot,
} from '@/projects/interfaces/projects.types';
import { readProjectInput } from '@/core/toolchain/project-input';
import { buildProjectInventory } from '@/projects/analysis/project-inventory';
import {
  compareProjectText,
  lockedVersionsForSpec,
} from '@/projects/locks/project-lock-common';

export const PROJECT_FS = Symbol('PROJECT_FS');
export const PROJECT_RUNTIME = Symbol('PROJECT_RUNTIME');

const PROJECT_INPUT_FILENAMES = [
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'npm-shrinkwrap.json',
  '.npmrc',
  '.yarnrc',
  '.yarnrc.yml',
  'pnpm-workspace.yaml',
] as const;

interface IActiveAnalysis {
  job: IProjectAnalysisJob;
  input: IProjectInput;
  controller: AbortController;
  timer?: ReturnType<typeof setTimeout>;
  readToken?: symbol;
}

@Injectable()
export class ProjectsService implements IProjectsService, OnModuleDestroy {
  private readonly logger = new Logger(ProjectsService.name);
  private readonly unsubscribers: (() => void)[] = [];
  private current?: IActiveAnalysis;
  private closed = false;

  constructor(
    @Inject(PROJECT_RUNTIME) private readonly runtime: IProjectsRuntime,
    @Optional() private readonly events?: DomainEventsService,
  ) {
    if (this.events) {
      this.unsubscribers.push(
        this.events.on('file-ops.paths-deleted', ({ deletedPaths }) => {
          this.markStaleForDeletedPaths(deletedPaths);
        }),
        this.events.on('settings.scan-scope-changed', () => {
          this.invalidateAllAfterMutation();
        }),
        this.events.on('package-managers.pin-mutated', ({ path }) => {
          this.invalidateAfterMutation(path);
        }),
        this.events.on('npm-runner.stale-analysis', (event) => {
          if (event.scope === 'all') {
            this.invalidateAllAfterMutation();
          } else {
            this.invalidateAfterMutation(event.path);
          }
        }),
      );
    }
  }

  async detail(path: string): Promise<IProjectDetail> {
    this.assertOpen();
    const signal = new AbortController().signal;
    const input = await readProjectInput(
      path,
      this.runtime.lifecycle.getLatest(),
      signal,
      this.runtime.input,
    );
    const inventory = await buildProjectInventory(
      input,
      signal,
      this.runtime.lifecycle.getEndpoints?.(),
    );
    const dependencies = [...input.manifest.dependencies].sort((a, b) =>
      compareProjectText(a.name, b.name),
    );
    const warnings = new Set([
      ...input.warningCodes,
      ...inventory.warningCodes,
    ]);
    if (dependencies.length > 2000) warnings.add('LIMIT_EXCEEDED');
    if (input.registryPolicy) warnings.add(input.registryPolicy);
    const diskUsage = await this.diskSummary(input, signal);
    const running = this.current?.job;
    return structuredClone({
      path: input.path,
      requestPath: input.requestPath,
      activeAnalysisJobId:
        running?.status === 'running' &&
        this.comparable(running.path) === this.comparable(input.path)
          ? running.jobId
          : undefined,
      name: input.manifest.name,
      version: input.manifest.version,
      manager: input.manager,
      packageManager: input.manifest.packageManager,
      lockfile: input.lock?.name ?? null,
      ...(input.lock?.importerPath
        ? { lockfileScope: 'workspace' as const }
        : {}),
      scanId: input.scanId,
      inputHash: input.inputHash,
      readAt: input.readAt,
      dependencies: dependencies.slice(0, 2000).map((dependency) => ({
        ...dependency,
        declarations: dependency.declarations.map((declaration) => ({
          ...declaration,
          lockedVersions: lockedVersionsForSpec(
            inventory,
            dependency.name,
            declaration.spec,
          ),
        })),
        lockedVersions: inventory.direct.get(dependency.name) ?? [],
      })),
      scripts: input.manifest.scripts,
      warnings: [...warnings].sort(compareProjectText),
      diskUsage,
    });
  }

  async start({ path }: { path: string }): Promise<IProjectAnalysisStart> {
    this.assertOpen();
    const controller = new AbortController();
    const input = structuredClone(
      await readProjectInput(
        path,
        this.runtime.lifecycle.getLatest(),
        controller.signal,
        this.runtime.input,
      ),
    );
    this.assertOpen();
    const latest = this.runtime.lifecycle.getLatest();
    if (!this.isMember(input, latest)) {
      throw new AppException(
        409,
        'Project is not in the latest scan',
        'CONFLICT',
        { reason: 'PROJECT_NOT_SCANNED' },
      );
    }
    if (latest.scanId !== input.scanId) {
      throw new AppException(
        409,
        'Project input changed while reading',
        'CONFLICT',
        { reason: 'INPUT_CHANGED' },
      );
    }
    // Keep the gate check and slot reservation in one synchronous turn.
    this.runtime.lifecycle.assertIdle();
    if (this.current?.job.status === 'running') {
      const running = this.current.job;
      if (this.comparable(running.path) === this.comparable(input.path)) {
        return { jobId: running.jobId, status: running.status };
      }
      throw new AppException(
        409,
        'A project analysis is already running',
        'CONFLICT',
        {
          reason: 'ANALYSIS_RUNNING',
          jobId: running.jobId,
          path: running.requestPath,
        },
      );
    }
    const startedAt = this.runtime.lifecycle.now().toISOString();
    const job: IProjectAnalysisJob = {
      jobId: randomUUID(),
      status: 'running',
      path: input.path,
      requestPath: input.requestPath,
      scanId: input.scanId,
      inputHash: input.inputHash,
      phase: 'reading',
      partial: true,
      stale: false,
      startedAt,
      finishedAt: null,
      checkedAt: null,
      outdated: {
        state: 'pending',
        items: [],
        warningCodes: [],
        failureCode: null,
        checkedCount: 0,
        totalCount: null,
      },
      audit: {
        state: 'pending',
        items: [],
        warningCodes: [],
        failureCode: null,
        checkedCount: 0,
        totalCount: null,
      },
      warningCodes: [...input.warningCodes],
      failureCode: null,
    };
    const active: IActiveAnalysis = { job, input, controller };
    this.current = active;
    const readToken = this.runtime.lifecycle.enterRead?.();
    active.readToken = readToken;
    try {
      if (this.runtime.lifecycle.timeoutMs !== undefined) {
        active.timer = setTimeout(() => {
          this.finish(active, 'timed_out', 'TIMED_OUT');
        }, this.runtime.lifecycle.timeoutMs);
      }
      void this.run(active).catch(() => {
        if (!this.isRunning(active)) return;
        this.logger.error({
          jobId: active.job.jobId,
          phase: active.job.phase,
          code: 'INTERNAL_SERVER_ERROR',
        });
        this.finish(active, 'failed', 'INTERNAL_SERVER_ERROR');
      });
    } catch (error) {
      if (active.timer !== undefined) clearTimeout(active.timer);
      active.timer = undefined;
      if (readToken) {
        this.runtime.lifecycle.leaveRead?.(readToken);
        active.readToken = undefined;
      }
      if (this.current === active) {
        this.current = undefined;
      }
      throw error;
    }
    return { jobId: job.jobId, status: job.status };
  }

  get(jobId: string): IProjectAnalysisJob {
    return structuredClone(this.requireJob(jobId).job);
  }

  cancel(jobId: string): IProjectAnalysisJob {
    const active = this.requireJob(jobId);
    this.finish(active, 'cancelled', 'CANCELLED');
    return structuredClone(active.job);
  }

  hasRunningAnalysis(): boolean {
    return this.current?.job.status === 'running';
  }

  invalidateAfterMutation(path: string): void {
    const active = this.current;
    if (!active || this.comparable(active.job.path) !== this.comparable(path)) {
      return;
    }
    this.invalidateActive(active);
  }

  invalidateAllAfterMutation(): void {
    const active = this.current;
    if (!active) return;
    this.invalidateActive(active);
  }

  markStaleForDeletedPaths(deletedPaths: readonly string[]): void {
    const active = this.current;
    if (!active || deletedPaths.length === 0) return;
    const platform = this.runtime.input.platform;
    const api = pathApi(platform);
    const jobPath = this.comparable(active.job.path);
    const requestPath = this.comparable(active.job.requestPath);
    const workspaceRoot = active.input.workspaceRoot
      ? this.comparable(active.input.workspaceRoot)
      : null;
    const inputFiles = new Set<string>();
    for (const filename of PROJECT_INPUT_FILENAMES) {
      inputFiles.add(this.comparable(api.join(active.job.path, filename)));
      inputFiles.add(
        this.comparable(api.join(active.job.requestPath, filename)),
      );
      if (active.input.workspaceRoot) {
        inputFiles.add(
          this.comparable(api.join(active.input.workspaceRoot, filename)),
        );
      }
    }
    const matched = deletedPaths.some((deleted) => {
      if (!deleted) return false;
      const key = this.comparable(deleted);
      return (
        isSameOrInside(jobPath, key, platform) ||
        isSameOrInside(requestPath, key, platform) ||
        (workspaceRoot !== null &&
          isSameOrInside(workspaceRoot, key, platform)) ||
        inputFiles.has(key)
      );
    });
    if (matched) {
      active.job.stale = true;
    }
  }

  private invalidateActive(active: IActiveAnalysis): void {
    active.job.stale = true;
    active.job.warningCodes = [
      ...new Set([...active.job.warningCodes, 'INPUT_CHANGED' as const]),
    ].sort(compareProjectText);
    this.finish(active, 'cancelled', 'INPUT_CHANGED');
  }

  onModuleDestroy(): void {
    for (const unsubscribe of this.unsubscribers) unsubscribe();
    this.unsubscribers.length = 0;
    this.closed = true;
    if (this.current) this.finish(this.current, 'cancelled', 'CANCELLED');
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new AppException(
        503,
        'Project analysis service is shutting down',
        'SERVICE_UNAVAILABLE',
      );
    }
  }

  private comparable(path: string): string {
    const platform = this.runtime.input.platform;
    return toComparable(pathApi(platform).resolve(path), platform);
  }

  private isMember(input: IProjectInput, scan: ProjectScanSnapshot): boolean {
    const canonical = this.comparable(input.path);
    const lexical = this.comparable(input.requestPath);
    return scan.projects.some((project) => {
      const path = this.comparable(project.path);
      return path === canonical || path === lexical;
    });
  }

  private requireJob(jobId: string): IActiveAnalysis {
    if (!this.current || this.current.job.jobId !== jobId) {
      throw new NotFoundException('Project analysis job', jobId);
    }
    return this.current;
  }

  private isRunning(active: IActiveAnalysis): boolean {
    return this.current === active && active.job.status === 'running';
  }

  private async diskSummary(
    input: IProjectInput,
    signal: AbortSignal,
  ): Promise<IProjectDetail['diskUsage']> {
    const { fs, platform } = this.runtime.input;
    const candidate = pathApi(platform).join(input.path, 'node_modules');
    try {
      const before = await fs.lstat(candidate);
      signal.throwIfAborted();
      if (!before.isDirectory?.() || before.isSymbolicLink()) return null;
      const canonical = await fs.realpath(candidate);
      signal.throwIfAborted();
      if (
        !isSameOrInside(canonical, input.path, platform) ||
        this.comparable(canonical) === this.comparable(input.path)
      )
        return null;
      const after = await fs.lstat(candidate);
      signal.throwIfAborted();
      if (
        !after.isDirectory?.() ||
        after.isSymbolicLink() ||
        before.dev !== after.dev ||
        before.ino !== after.ino ||
        before.ctimeMs !== after.ctimeMs ||
        before.mtimeMs !== after.mtimeMs ||
        this.comparable(await fs.realpath(candidate)) !==
          this.comparable(canonical)
      )
        return null;
      signal.throwIfAborted();
      return structuredClone(
        this.runtime.lifecycle.peekCompletedSize(canonical),
      );
    } catch {
      signal.throwIfAborted();
      return null;
    }
  }

  private async run(active: IActiveAnalysis): Promise<void> {
    const signal = active.controller.signal;
    const result = await this.runtime.analyze(
      structuredClone(active.input),
      signal,
      {
        registry: this.runtime.registry,
        buildInventory: buildProjectInventory,
        now: () => this.runtime.lifecycle.now(),
        endpoints: this.runtime.lifecycle.getEndpoints?.(),
        onSnapshot: (snapshot) => {
          if (!this.isRunning(active)) return;
          const update = structuredClone(snapshot);
          active.job = {
            ...active.job,
            outdated: update.outdated,
            audit: update.audit,
            warningCodes: update.warningCodes,
            phase: update.phase === 'done' ? 'validating' : update.phase,
            partial: true,
          };
        },
      },
    );
    if (!this.isRunning(active)) return;
    active.job = {
      ...active.job,
      ...structuredClone(result),
      phase: 'validating',
      partial: true,
    };
    let stale: boolean;
    let checkedAt: string | null = null;
    try {
      const checked = await readProjectInput(
        active.input.requestPath,
        this.runtime.lifecycle.getLatest(),
        signal,
        this.runtime.input,
      );
      if (!this.isRunning(active)) return;
      const latest = this.runtime.lifecycle.getLatest();
      stale =
        checked.inputHash !== active.input.inputHash ||
        checked.scanId !== active.input.scanId ||
        latest.scanId !== active.input.scanId ||
        this.comparable(checked.path) !== this.comparable(active.input.path) ||
        !this.isMember(active.input, latest);
      checkedAt = this.runtime.lifecycle.now().toISOString();
    } catch {
      if (!this.isRunning(active)) return;
      stale = true;
    }
    if (!this.isRunning(active)) return;
    const combinedStale = active.job.stale || stale;
    active.job.checkedAt = checkedAt;
    active.job.stale = combinedStale;
    active.job.partial =
      result.partial ||
      combinedStale ||
      active.job.outdated.state !== 'complete' ||
      active.job.audit.state !== 'complete';
    this.finish(active, 'completed', combinedStale ? 'INPUT_CHANGED' : null);
  }

  private finish(
    active: IActiveAnalysis,
    status: Exclude<AnalysisStatus, 'running'>,
    code: ProjectAnalysisCode | null,
  ): void {
    if (!this.isRunning(active)) return;
    if (active.readToken) {
      this.runtime.lifecycle.leaveRead?.(active.readToken);
      active.readToken = undefined;
    }
    active.job.status = status;
    active.job.phase = 'done';
    active.job.finishedAt = this.runtime.lifecycle.now().toISOString();
    active.job.failureCode = code;
    active.job.partial = status !== 'completed' || active.job.partial;
    if (code) {
      active.job.warningCodes = [
        ...new Set([...active.job.warningCodes, code]),
      ].sort(compareProjectText);
    }
    if (status !== 'completed') {
      active.job.checkedAt = null;
      for (const section of [active.job.outdated, active.job.audit]) {
        if (section.state === 'pending' || section.state === 'running') {
          section.state = section.items.length > 0 ? 'partial' : 'unavailable';
          section.failureCode = code;
          if (code && !section.warningCodes.includes(code)) {
            section.warningCodes.push(code);
          }
        }
      }
    }
    if (active.timer !== undefined) clearTimeout(active.timer);
    active.timer = undefined;
    active.controller.abort();
  }
}
