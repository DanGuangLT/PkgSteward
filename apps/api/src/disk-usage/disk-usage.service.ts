import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import {
  AppException,
  ForbiddenException,
  InternalServerException,
  NotFoundException,
  ValidationException,
} from '@/common/exceptions/app.exception';
import {
  pathApi,
  toComparable,
  toPathPlatform,
} from '@/common/utils/path.util';
import { PathGuardService } from '@/core/path-guard/path-guard.service';
import { MutationGateService } from '@/core/mutation-gate/mutation-gate.service';
import { DomainEventsService } from '@/core/events/domain-events.service';
import { DISK_FS, type IDiskFs } from '@/core/fs/disk-fs';
import { DiskUsageCache } from '@/disk-usage/cache/disk-usage-cache';
import { DISK_WALKER } from '@/disk-usage/traversal/disk-usage-walker';
import type { IDiskUsageService } from '@/disk-usage/interfaces/disk-usage.service.interface';
import type {
  DiskWalker,
  DiskStatus,
  ICompletedDiskSize,
  IDiskMarkerFs,
  IDiskUsageActiveJob,
  IDiskUsageJob,
  IDiskUsageStart,
  IStartDiskUsage,
} from '@/disk-usage/interfaces/disk-usage.types';

export const DISK_MARKER_FS = Symbol('DISK_MARKER_FS');

const MARKER_SEGMENTS: readonly (readonly string[])[] = [
  ['package.json'],
  ['package-lock.json'],
  ['pnpm-lock.yaml'],
  ['yarn.lock'],
  ['npm-shrinkwrap.json'],
  ['node_modules'],
  ['node_modules', '.package-lock.json'],
  ['node_modules', '.modules.yaml'],
  ['.package-lock.json'],
  ['.modules.yaml'],
  ['.yarn-integrity'],
];

interface IActiveMeasurement {
  job: IDiskUsageJob;
  requestPath: string;
  rootMtimeNs: bigint;
  fingerprint: string;
  controller: AbortController;
  readToken?: symbol;
}

@Injectable()
export class DiskUsageService implements IDiskUsageService, OnModuleDestroy {
  private readonly logger = new Logger(DiskUsageService.name);
  private readonly platform = toPathPlatform();
  private readonly unsubscribers: (() => void)[] = [];
  private current?: IActiveMeasurement;
  private closed = false;

  constructor(
    private readonly pathGuard: PathGuardService,
    @Inject(DISK_WALKER) private readonly walker: DiskWalker,
    @Inject(DISK_FS) private readonly fs: IDiskFs,
    private readonly cache: DiskUsageCache,
    private readonly gate: MutationGateService,
    @Optional()
    @Inject(DISK_MARKER_FS)
    private readonly markerFs?: IDiskMarkerFs,
    @Optional() private readonly events?: DomainEventsService,
  ) {
    if (this.events) {
      this.unsubscribers.push(
        this.events.on('file-ops.paths-deleted', () => {
          this.clearCache();
        }),
        this.events.on('settings.scan-scope-changed', () => {
          this.clearCache();
        }),
        this.events.on('scanner.project-drifted', () => {
          this.clearCache();
        }),
        this.events.on('npm-runner.clear-disk-usage', () => {
          this.clearCache();
        }),
      );
    }
  }

  async start({
    path,
    view = 'directory',
    force = false,
  }: IStartDiskUsage): Promise<IDiskUsageStart> {
    this.assertOpen();
    const { realPath, resolvedPath } = await this.pathGuard.assertAllowed(path);
    this.assertOpen();
    const basename = pathApi(this.platform).basename(path);
    if (
      view === 'packages' &&
      (this.platform === 'win32' ? basename.toLowerCase() : basename) !==
        'node_modules'
    ) {
      throw new ValidationException(
        'Package view requires a node_modules directory',
      );
    }
    const root = await this.statRoot(realPath);
    this.assertOpen();
    if (!root.isDirectory()) {
      throw new ValidationException('Disk usage path must be a directory');
    }
    const fingerprint = this.markerFs
      ? await this.computeMarkerFingerprint(realPath)
      : '';
    this.assertOpen();
    // Check after authorization/stat awaits; keep cache lookup and slot reservation synchronous.
    this.gate.assertIdle();
    if (this.current?.job.status === 'running') {
      const { job: running, requestPath } = this.current;
      if (
        toComparable(running.path, this.platform) ===
          toComparable(realPath, this.platform) &&
        running.view === view
      ) {
        return { jobId: running.jobId, status: 'running' };
      }
      throw new AppException(
        409,
        'A disk usage measurement is already running',
        'CONFLICT',
        { jobId: running.jobId, path: running.path, requestPath },
      );
    }
    if (force) this.cache.clear();
    const cached = force
      ? null
      : fingerprint
        ? this.cache.get(realPath, view, root.mtimeNs, fingerprint)
        : this.cache.get(realPath, view, root.mtimeNs);
    const startedAt = new Date().toISOString();
    const jobId = randomUUID();
    const job: IDiskUsageJob = cached
      ? {
          ...cached,
          jobId,
          path: realPath,
          view,
          startedAt,
          finishedAt: startedAt,
          cacheHit: true,
        }
      : {
          jobId,
          status: 'running',
          path: realPath,
          view,
          metric: 'unique-apparent',
          phase: 'listing',
          partial: true,
          stopReason: null,
          sizeBytes: null,
          fileCount: null,
          children: [],
          progress: {
            visitedDirs: 0,
            visitedEntries: 0,
            skippedCount: 0,
            skippedLinks: 0,
          },
          startedAt,
          measuredAt: null,
          cacheHit: false,
          failureCode: null,
        };
    const active: IActiveMeasurement = {
      job,
      requestPath: resolvedPath,
      rootMtimeNs: root.mtimeNs,
      fingerprint,
      controller: new AbortController(),
    };
    // Giữ slot trước await tiếp theo để hai start không cùng chạy walker.
    this.current = active;
    if (!cached) {
      const readToken = this.gate.enterRead();
      active.readToken = readToken;
      try {
        void this.run(active).catch((error: unknown) => {
          // Promise của job đã huỷ/bị thay settle muộn là bình thường, không log lỗi.
          if (!this.isRunning(active)) return;
          this.logger.error(
            'Disk usage measurement failed',
            error instanceof Error ? error.stack : error,
          );
          this.finish(active, 'failed');
        });
      } catch (error) {
        this.gate.leaveRead(readToken);
        active.readToken = undefined;
        if (this.current === active) {
          this.current = undefined;
        }
        throw error;
      }
    }
    return { jobId, status: job.status };
  }

  hasRunningMeasurement(): boolean {
    return this.current?.job.status === 'running';
  }

  getActive(): IDiskUsageActiveJob | null {
    const active = this.current;
    if (active?.job.status !== 'running') return null;
    return { ...structuredClone(active.job), requestPath: active.requestPath };
  }

  get(jobId: string): IDiskUsageJob {
    return structuredClone(this.requireJob(jobId).job);
  }

  cancel(jobId: string): IDiskUsageJob {
    const active = this.requireJob(jobId);
    this.finish(active, 'cancelled');
    return structuredClone(active.job);
  }

  peekCompletedSize(canonicalPath: string): ICompletedDiskSize | null {
    return this.cache.peekCompletedSize(canonicalPath);
  }

  clearCache(): void {
    this.cache.clear();
  }

  private requireJob(jobId: string): IActiveMeasurement {
    if (!this.current || this.current.job.jobId !== jobId) {
      throw new NotFoundException('Disk usage job', jobId);
    }
    return this.current;
  }

  private isRunning(active: IActiveMeasurement): boolean {
    return this.current === active && active.job.status === 'running';
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new AppException(
        503,
        'Disk usage service is shutting down',
        'SERVICE_UNAVAILABLE',
      );
    }
  }

  private fsFailureCode(
    error: unknown,
  ): NonNullable<IDiskUsageJob['failureCode']> {
    const code =
      error !== null && typeof error === 'object' && 'code' in error
        ? error.code
        : null;
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'NOT_FOUND';
    if (code === 'EACCES' || code === 'EPERM') return 'FORBIDDEN';
    return 'INTERNAL_SERVER_ERROR';
  }

  private async statRoot(path: string): Promise<BigIntStats> {
    try {
      return await this.fs.lstat(path);
    } catch (error) {
      if (error instanceof AppException) throw error;
      const failureCode = this.fsFailureCode(error);
      if (failureCode === 'NOT_FOUND') {
        throw new NotFoundException('Disk usage path', path);
      }
      if (failureCode === 'FORBIDDEN') {
        throw new ForbiddenException('Disk usage path is not readable');
      }
      this.logger.error(
        'Could not inspect disk usage path',
        error instanceof Error ? error.stack : error,
      );
      throw new InternalServerException('Could not inspect disk usage path');
    }
  }

  private async run(active: IActiveMeasurement): Promise<void> {
    const isProtected = await this.pathGuard.createProtectedTreeMatcher();
    if (!this.isRunning(active)) return;
    const snapshot = await this.walker(
      structuredClone(active.job),
      active.controller.signal,
      {
        fs: this.fs,
        platform: this.platform,
        isProtected,
        onError: (error) => {
          if (!this.isRunning(active)) return;
          this.logger.error(
            'Disk usage measurement failed',
            error instanceof Error ? error.stack : error,
          );
        },
        onSnapshot: (update) => {
          if (!this.isRunning(active) || update.jobId !== active.job.jobId) {
            return;
          }
          // Walker phát terminal trước resolve; chỉ run/finish được đóng job.
          active.job = {
            ...structuredClone(update),
            status: 'running',
            partial: true,
            measuredAt: null,
          };
          delete active.job.finishedAt;
        },
      },
    );
    if (!this.isRunning(active)) return;
    const result = structuredClone(snapshot);
    if (result.status === 'running') {
      throw new InternalServerException('Disk usage walker did not finish');
    }
    if (result.status === 'completed' && !result.partial) {
      let root: BigIntStats;
      try {
        root = await this.fs.lstat(active.job.path, active.controller.signal);
      } catch (error) {
        if (!this.isRunning(active)) return;
        const failureCode = this.fsFailureCode(error);
        if (failureCode === 'INTERNAL_SERVER_ERROR') {
          this.logger.error(
            'Disk usage measurement failed',
            error instanceof Error ? error.stack : error,
          );
        }
        this.finish(active, 'failed', {
          ...result,
          failureCode,
          finishedAt: new Date().toISOString(),
        });
        return;
      }
      // Huỷ hoặc thay job trong lúc stat phải chặn cả publish lẫn cache.
      if (!this.isRunning(active)) return;
      const finalFingerprint = this.markerFs
        ? await this.computeMarkerFingerprint(active.job.path)
        : '';
      if (!this.isRunning(active)) return;
      if (
        !root.isDirectory() ||
        root.mtimeNs !== active.rootMtimeNs ||
        finalFingerprint !== active.fingerprint
      ) {
        result.partial = true;
      } else if (result.stopReason === null) {
        if (active.fingerprint) {
          this.cache.put(result, active.rootMtimeNs, active.fingerprint);
        } else {
          this.cache.put(result, active.rootMtimeNs);
        }
      }
    }
    this.finish(active, result.status, result);
  }

  private async computeMarkerFingerprint(rootDir: string): Promise<string> {
    if (!this.markerFs) return '';
    const api = pathApi(this.platform);
    const markerFs = this.markerFs;
    const parts = await Promise.all(
      MARKER_SEGMENTS.map(async (segments): Promise<string | null> => {
        const target = api.join(rootDir, ...segments);
        const label = segments.join('/');
        try {
          const stats = await markerFs.lstat(target);
          if (stats.isSymbolicLink()) return `${label}:link`;
          if (
            stats.isFile() ||
            (segments.length === 1 &&
              segments[0] === 'node_modules' &&
              stats.isDirectory())
          ) {
            const size =
              typeof stats.size === 'bigint' || typeof stats.size === 'number'
                ? stats.size.toString()
                : '';
            return `${label}:${stats.mtimeNs.toString()}:${size}`;
          }
          return `${label}:other`;
        } catch (error) {
          const code =
            error !== null &&
            typeof error === 'object' &&
            'code' in error &&
            typeof error.code === 'string'
              ? error.code
              : 'ERR';
          if (code === 'ENOENT' || code === 'ENOTDIR') return null;
          return `${label}:err:${code}`;
        }
      }),
    );
    return parts.filter((part): part is string => part !== null).join('|');
  }

  private finish(
    active: IActiveMeasurement,
    status: Exclude<DiskStatus, 'running'>,
    snapshot?: IDiskUsageJob,
  ): void {
    if (!this.isRunning(active)) return;
    if (active.readToken) {
      this.gate.leaveRead(active.readToken);
      active.readToken = undefined;
    }
    active.job = structuredClone(snapshot ?? active.job);
    active.job.status = status;
    active.job.partial = status !== 'completed' || active.job.partial;
    active.job.finishedAt = snapshot?.finishedAt ?? new Date().toISOString();
    if (status === 'cancelled') active.job.stopReason = 'cancelled';
    if (status !== 'completed') {
      for (const row of active.job.children) {
        if (row.state === 'pending' || row.state === 'measuring') {
          row.state = 'partial';
        }
      }
    }
    active.job.measuredAt =
      status === 'completed'
        ? (snapshot?.measuredAt ?? active.job.finishedAt)
        : null;
    active.job.failureCode =
      status === 'failed'
        ? (snapshot?.failureCode ?? 'INTERNAL_SERVER_ERROR')
        : null;
    active.controller.abort();
  }

  onModuleDestroy(): void {
    for (const unsubscribe of this.unsubscribers) unsubscribe();
    this.unsubscribers.length = 0;
    this.closed = true;
    if (this.current) this.finish(this.current, 'cancelled');
  }
}
