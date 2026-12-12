import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import type { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import { plainToInstance } from 'class-transformer';
import {
  RefreshProjectResultEntity,
  ScanJobEntity,
  ScanResultEntity,
  ScanStartEntity,
  ScanVerifyResultEntity,
} from '@/scanner/entities/scan.entity';
import {
  AppException,
  ForbiddenException,
  InternalServerException,
  NotFoundException,
  ValidationException,
} from '@/common/exceptions/app.exception';
import {
  hasTraversalSegment,
  isFullyQualifiedPath,
  isSameOrInside,
  pathApi,
  toComparable,
  toPathPlatform,
} from '@/common/utils/path.util';
import { parseScanRootPaths } from '@/config/environment/scan-roots';
import type { ScanRoots } from '@/config/environment/scan-roots';
import { PathGuardService } from '@/core/path-guard/path-guard.service';
import type {
  PathChecker,
  PathCheckResult,
} from '@/core/path-guard/interfaces/path-guard.types';
import { MutationGateService } from '@/core/mutation-gate/mutation-gate.service';
import { DomainEventsService } from '@/core/events/domain-events.service';
import { DRIVE_DETECTOR } from '@/platform/interfaces/drive-detector.interface';
import type { IDriveDetector } from '@/platform/interfaces/drive-detector.interface';
import type { IScannerService } from '@/scanner/interfaces/scanner.service.interface';
import type {
  IDirectoryMetadata,
  IRefreshProjectResult,
  IScanCacheKey,
  IScanFs,
  IScanJob,
  IScanProjectMetadata,
  IScannedProject,
  IScanResult,
  IScanStart,
  IScanVerifyDriftedItem,
  IScanVerifyResult,
  IStoredScanResult,
  IWalkSnapshot,
  ProjectDriftStatus,
  ScanStatus,
  ScanWalker,
} from '@/scanner/interfaces/scanner.types';
import { SCAN_CONCURRENCY, SCAN_WALKER } from '@/scanner/discovery/scan-walker';
import { inspectScanDirectory } from '@/scanner/discovery/project-metadata';
import { makeScanCacheKey, ScannerCache } from '@/scanner/cache/scanner-cache';
import { DiskUsageService } from '@/disk-usage/disk-usage.service';
import { RuntimeConfigService } from '@/core/runtime-config/runtime-config.service';
import {
  isProjectRecord,
  jsonDepthWithinLimit,
} from '@/common/utils/structured-data.util';

interface IActiveScan {
  job: IScanJob;
  roots: ScanRoots;
  key: IScanCacheKey;
  controller: AbortController;
  timer?: ReturnType<typeof setTimeout>;
  readToken?: symbol;
}

const MAX_MANIFEST_BYTES = 1024 * 1024;
const MISSING_CODES = new Set(['ENOENT', 'ENOTDIR']);
const INACCESSIBLE_CODES = new Set(['EACCES', 'EPERM', 'EBUSY']);

const errorCode = (error: unknown): string | undefined =>
  error !== null &&
  typeof error === 'object' &&
  'code' in error &&
  typeof error.code === 'string'
    ? error.code
    : undefined;

const isPlainManifestObject = (content: string): boolean => {
  if (Buffer.byteLength(content, 'utf8') > MAX_MANIFEST_BYTES) return false;
  const stripped = content.replace(/^\uFEFF/, '');
  if (!jsonDepthWithinLimit(stripped)) return false;
  try {
    return isProjectRecord(JSON.parse(stripped) as unknown);
  } catch {
    return false;
  }
};

const sameProjectMetadata = (
  a: IScanProjectMetadata,
  b: IScanProjectMetadata,
): boolean =>
  a.path === b.path &&
  a.name === b.name &&
  a.packageManager === b.packageManager &&
  a.hasLockfile === b.hasLockfile &&
  a.lastActivityAt === b.lastActivityAt &&
  a.nodeModules.exists === b.nodeModules.exists &&
  a.nodeModules.path === b.nodeModules.path;

const scanFs: IScanFs = {
  readdir: (directory) => fs.readdir(directory, { withFileTypes: true }),
  lstat: (file) => fs.lstat(file),
  realpath: (file) => fs.realpath(file),
  readFile: (file, signal) => fs.readFile(file, { encoding: 'utf8', signal }),
};

@Injectable()
export class ScannerService
  implements IScannerService, OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(ScannerService.name);
  private readonly platform = toPathPlatform();
  private readonly unsubscribers: (() => void)[] = [];
  private current?: IActiveScan;
  private latest?: IStoredScanResult;
  private refreshQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly config: ConfigService,
    private readonly pathGuard: PathGuardService,
    @Inject(DRIVE_DETECTOR) private readonly detector: IDriveDetector,
    @Inject(SCAN_WALKER) private readonly walker: ScanWalker,
    private readonly cache: ScannerCache,
    private readonly diskUsage: DiskUsageService,
    private readonly gate: MutationGateService,
    @Optional() private readonly runtimeConfig?: RuntimeConfigService,
    @Optional() private readonly events?: DomainEventsService,
  ) {
    if (this.events) {
      this.unsubscribers.push(
        this.events.on('file-ops.paths-deleted', async ({ deletedPaths }) => {
          this.applyDeletions(deletedPaths);
          await this.flushCache();
        }),
        this.events.on('settings.scan-scope-changed', () =>
          this.invalidateForConfigChange(),
        ),
        this.events.on('package-managers.pin-mutated', ({ path }) =>
          this.refreshProject(path),
        ),
        this.events.on('npm-runner.refresh-project', ({ path }) =>
          this.refreshProject(path),
        ),
      );
    }
  }

  private configuration() {
    const rawRoots = this.runtimeConfig
      ? this.runtimeConfig.getScanRootPathsRaw()
      : this.config.get<string>('SCAN_ROOT_PATHS');
    const roots = parseScanRootPaths(rawRoots, this.platform);
    const maxDepth = this.runtimeConfig
      ? this.runtimeConfig.getMaxScanDepth()
      : Number(this.config.get<number>('MAX_SCAN_DEPTH') ?? 0);
    return { roots, key: makeScanCacheKey(roots, maxDepth, this.platform) };
  }

  async invalidateForConfigChange(): Promise<void> {
    if (this.hasRunningScan()) {
      throw new AppException(409, 'A scan is currently running', 'CONFLICT');
    }
    this.latest = undefined;
    await this.cache.clear();
  }

  async onModuleInit(): Promise<void> {
    const cached = await this.cache.load(this.configuration().key);
    if (cached) this.latest = structuredClone(cached.result);
  }

  startScan(): IScanStart {
    this.gate.assertIdle();
    if (this.current?.job.status === 'running') {
      return plainToInstance(ScanStartEntity, {
        scanId: this.current.job.scanId,
        status: 'running',
      });
    }
    const active: IActiveScan = {
      ...this.configuration(),
      job: {
        scanId: randomUUID(),
        status: 'running',
        partial: false,
        progress: { visitedDirs: 0, foundProjects: 0, skippedCount: 0 },
        startedAt: new Date().toISOString(),
      },
      controller: new AbortController(),
    };
    // Giữ slot và đặt timeout (nếu có) trước cả bước phát hiện ổ đĩa.
    this.current = active;
    const readToken = this.gate.enterRead();
    active.readToken = readToken;
    try {
      const timeout = this.runtimeConfig
        ? this.runtimeConfig.getScanTimeoutMs()
        : this.config.get<number>('SCAN_TIMEOUT_MS');
      // Khi giá trị đã validate là undefined, ConfigService có thể trả lại chuỗi process.env.
      if (typeof timeout === 'number') {
        active.timer = setTimeout(
          () => this.finish(active, 'timed_out'),
          timeout,
        );
      }
      void this.run(active).catch((error: unknown) => {
        if (this.isRunning(active)) {
          this.logger.error(
            'Scan failed',
            error instanceof Error ? error.stack : error,
          );
          this.finish(active, 'failed');
        }
      });
    } catch (error) {
      if (active.timer !== undefined) {
        clearTimeout(active.timer);
        active.timer = undefined;
      }
      this.gate.leaveRead(readToken);
      active.readToken = undefined;
      if (this.current === active) {
        this.current = undefined;
      }
      throw error;
    }
    return plainToInstance(ScanStartEntity, {
      scanId: active.job.scanId,
      status: active.job.status,
    });
  }

  hasRunningScan(): boolean {
    return this.current?.job.status === 'running';
  }

  getActiveScan(): IScanJob | null {
    const job = this.current?.job;
    return job?.status === 'running' ? this.getScan(job.scanId) : null;
  }

  getScan(scanId: string): IScanJob {
    return plainToInstance(
      ScanJobEntity,
      structuredClone(this.requireScan(scanId).job),
    );
  }

  cancelScan(scanId: string): IScanJob {
    const active = this.requireScan(scanId);
    this.finish(active, 'cancelled');
    return plainToInstance(ScanJobEntity, structuredClone(active.job));
  }

  getLatest(): IScanResult {
    if (!this.latest) throw new NotFoundException('Latest scan');
    const latest = structuredClone(this.latest);
    const projects = latest.projects.map((project) => {
      const size = project.nodeModules.exists
        ? this.diskUsage.peekCompletedSize(project.nodeModules.path)
        : null;
      return {
        ...project,
        nodeModules: {
          ...project.nodeModules,
          sizeBytes: size?.sizeBytes ?? null,
          sizeMeasuredAt: size?.measuredAt ?? null,
        },
      };
    });
    const orphanNodeModules = latest.orphanNodeModules.map((orphan) => {
      const size = this.diskUsage.peekCompletedSize(orphan.path);
      return {
        ...orphan,
        sizeBytes: size?.sizeBytes ?? null,
        sizeMeasuredAt: size?.measuredAt ?? null,
      };
    });
    return plainToInstance(ScanResultEntity, {
      ...latest,
      projects,
      orphanNodeModules,
    });
  }

  private enqueueRefresh<T>(task: () => Promise<T>): Promise<T> {
    const run = this.refreshQueue.then(task);
    this.refreshQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  refreshProject(path: string): Promise<void> {
    return this.enqueueRefresh(async () => {
      const latest = this.latest;
      if (!latest) return;
      const comparable = toComparable(path, this.platform);
      const index = latest.projects.findIndex(
        (project) => toComparable(project.path, this.platform) === comparable,
      );
      if (index === -1) return;
      const directory = latest.projects[index].path;
      let entries: Dirent[] | null;
      try {
        entries = await scanFs.readdir(directory);
      } catch (error) {
        // Lệnh chạy có thể xoá cả thư mục dự án: bỏ mục đó, không giữ cổng mãi.
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
        entries = null;
      }
      const { project } = entries
        ? await inspectScanDirectory(directory, entries, {
            platform: this.platform,
            fs: scanFs,
            signal: new AbortController().signal,
          })
        : { project: null };
      const projects = [...latest.projects];
      if (project) projects[index] = project;
      else projects.splice(index, 1);
      const result: IStoredScanResult = { ...latest, projects };
      this.latest = result;
      await this.cache.save({
        schemaVersion: 1,
        key: this.configuration().key,
        result: structuredClone(result),
      });
    });
  }

  flushCache(): Promise<void> {
    return this.cache.flush();
  }

  refreshProjectWithStatus(rawPath: string): Promise<IRefreshProjectResult> {
    return this.enqueueRefresh(async () => {
      this.gate.assertIdle();
      if (this.hasRunningScan()) {
        throw new AppException(409, 'A scan is currently running', 'CONFLICT');
      }
      if (!this.latest) throw new NotFoundException('Latest scan');
      if (
        typeof rawPath !== 'string' ||
        rawPath.trim() === '' ||
        rawPath.length > 32_768 ||
        rawPath.includes('\0') ||
        !isFullyQualifiedPath(rawPath, this.platform) ||
        hasTraversalSegment(rawPath)
      ) {
        throw new ValidationException('Invalid project path');
      }

      const api = pathApi(this.platform);
      const resolved = api.resolve(rawPath);
      const baseScanId = this.latest.scanId;

      let check: PathCheckResult;
      try {
        check = await this.pathGuard.check(resolved);
      } catch (error) {
        if (error instanceof InternalServerException) {
          const currentLatest = this.latest;
          const lexicalIndex = currentLatest
            ? this.findProjectIndex(currentLatest.projects, resolved)
            : -1;
          if (lexicalIndex !== -1) {
            try {
              await scanFs.lstat(resolved);
            } catch (statError) {
              const code = errorCode(statError);
              if (code && INACCESSIBLE_CODES.has(code)) {
                const entry = currentLatest.projects[lexicalIndex];
                return plainToInstance(RefreshProjectResultEntity, {
                  path: entry.path,
                  status: 'inaccessible',
                  driftReason: 'inaccessible',
                  project: this.overlayProject(entry),
                  scanId: currentLatest.scanId,
                });
              }
            }
          }
        }
        throw error;
      }

      if (!check.allowed) {
        if (check.code === 'INVALID_PATH') {
          throw new ValidationException(check.message);
        }
        if (check.code !== 'NOT_FOUND') {
          throw new ForbiddenException(check.message);
        }
      }

      const latestBefore = this.requireSameLatestScan(baseScanId);
      const matchReal =
        check.allowed && !check.path.isSymbolicLink
          ? check.path.realPath
          : undefined;
      const initialIndex = this.findProjectIndex(
        latestBefore.projects,
        resolved,
        matchReal,
      );
      if (initialIndex === -1) {
        throw new AppException(
          409,
          'Project is not in the latest scan',
          'CONFLICT',
          { reason: 'PROJECT_NOT_SCANNED' },
        );
      }
      const entry = latestBefore.projects[initialIndex];

      const commitRemoval = async (
        driftReason: ProjectDriftStatus,
      ): Promise<IRefreshProjectResult> => {
        this.gate.assertIdle();
        if (this.hasRunningScan()) {
          throw new AppException(
            409,
            'A scan is currently running',
            'CONFLICT',
          );
        }
        const latest = this.requireSameLatestScan(baseScanId);
        const index = this.findProjectIndex(latest.projects, entry.path);
        if (index === -1) {
          throw new AppException(
            409,
            'Project is not in the latest scan',
            'CONFLICT',
            { reason: 'PROJECT_NOT_SCANNED' },
          );
        }
        const target = latest.projects[index];
        const projects = [...latest.projects];
        projects.splice(index, 1);
        const result: IStoredScanResult = { ...latest, projects };
        await this.cache.save({
          schemaVersion: 1,
          key: this.configuration().key,
          result: structuredClone(result),
        });
        this.latest = result;
        this.events?.emitSync('scanner.project-drifted', { path: target.path });
        return plainToInstance(RefreshProjectResultEntity, {
          path: target.path,
          status: 'removed',
          driftReason,
          project: null,
          scanId: latest.scanId,
        });
      };

      const inaccessibleResult = (): IRefreshProjectResult =>
        plainToInstance(RefreshProjectResultEntity, {
          path: entry.path,
          status: 'inaccessible',
          driftReason: 'inaccessible',
          project: this.overlayProject(entry),
          scanId: latestBefore.scanId,
        });

      const probe = await this.probeDirectoryAndManifest(
        check,
        resolved,
        entry.path,
      );
      if (!probe.ok) {
        if (probe.driftReason === 'inaccessible') return inaccessibleResult();
        return commitRemoval(probe.driftReason);
      }

      const { realDir, pkgStats } = probe;
      let entries: Dirent[];
      try {
        entries = await scanFs.readdir(realDir);
      } catch (error) {
        const code = errorCode(error);
        if (code && MISSING_CODES.has(code))
          return commitRemoval('missing_dir');
        if (code && INACCESSIBLE_CODES.has(code)) return inaccessibleResult();
        throw new InternalServerException('Could not read project directory');
      }

      const pkgOversizedByStat =
        typeof pkgStats.size === 'number' && pkgStats.size > MAX_MANIFEST_BYTES;
      let manifestContent: string | null = null;
      let manifestBadPayload = pkgOversizedByStat;
      const boundedFs: IScanFs = {
        ...scanFs,
        readFile: async (file, signal) => {
          if (pkgOversizedByStat) return '{}';
          const content = await scanFs.readFile(file, signal);
          manifestContent = content;
          if (
            Buffer.byteLength(content, 'utf8') > MAX_MANIFEST_BYTES ||
            !jsonDepthWithinLimit(content.replace(/^\uFEFF/, ''))
          ) {
            manifestBadPayload = true;
            return '{}';
          }
          return content;
        },
      };

      let metadata: IDirectoryMetadata;
      try {
        metadata = await inspectScanDirectory(realDir, entries, {
          platform: this.platform,
          fs: boundedFs,
          signal: new AbortController().signal,
        });
      } catch (error) {
        const code = errorCode(error);
        if (code && MISSING_CODES.has(code)) {
          return commitRemoval('missing_manifest');
        }
        if (code && INACCESSIBLE_CODES.has(code)) return inaccessibleResult();
        if (
          error instanceof InternalServerException &&
          error.message === 'Package is no longer a regular file'
        ) {
          return commitRemoval('changed_type');
        }
        throw new InternalServerException('Could not inspect project metadata');
      }

      if (!metadata.project) {
        const packageEntry = entries.find((item) =>
          this.platform === 'win32'
            ? item.name.toLowerCase() === 'package.json'
            : item.name === 'package.json',
        );
        return commitRemoval(
          packageEntry ? 'changed_type' : 'missing_manifest',
        );
      }

      const updated = metadata.project;
      const driftReason: ProjectDriftStatus | null =
        manifestBadPayload ||
        manifestContent === null ||
        !isPlainManifestObject(manifestContent)
          ? 'invalid_manifest'
          : null;

      this.gate.assertIdle();
      if (this.hasRunningScan()) {
        throw new AppException(409, 'A scan is currently running', 'CONFLICT');
      }
      const latestAfter = this.requireSameLatestScan(baseScanId);
      const indexAfter = this.findProjectIndex(
        latestAfter.projects,
        entry.path,
      );
      if (indexAfter === -1) {
        throw new AppException(
          409,
          'Project is not in the latest scan',
          'CONFLICT',
          { reason: 'PROJECT_NOT_SCANNED' },
        );
      }
      const currentEntry = latestAfter.projects[indexAfter];
      const changed = !sameProjectMetadata(currentEntry, updated);
      if (changed) {
        const projects = [...latestAfter.projects];
        projects[indexAfter] = updated;
        const result: IStoredScanResult = { ...latestAfter, projects };
        await this.cache.save({
          schemaVersion: 1,
          key: this.configuration().key,
          result: structuredClone(result),
        });
        this.latest = result;
        if (
          (currentEntry.nodeModules.exists && !updated.nodeModules.exists) ||
          toComparable(currentEntry.nodeModules.path, this.platform) !==
            toComparable(updated.nodeModules.path, this.platform)
        ) {
          this.events?.emitSync('scanner.project-drifted', {
            path: updated.path,
          });
        }
      }

      return plainToInstance(RefreshProjectResultEntity, {
        path: updated.path,
        status: changed ? 'updated' : 'unchanged',
        driftReason,
        project: this.overlayProject(updated),
        scanId: latestAfter.scanId,
      });
    });
  }

  async verifyLatestScan(): Promise<IScanVerifyResult> {
    if (!this.latest) throw new NotFoundException('Latest scan');
    const latest = this.latest;
    const projects = [...latest.projects];
    if (projects.length === 0) {
      return plainToInstance(ScanVerifyResultEntity, {
        scanId: latest.scanId,
        verifiedAt: new Date().toISOString(),
        checkedCount: 0,
        drifted: [],
      });
    }

    let batchChecks: PathCheckResult[] | null = null;
    let fallbackCheck: PathChecker | undefined;
    try {
      const results = await this.pathGuard.checkMany(
        projects.map((project) => project.path),
      );
      if (results.length === projects.length) {
        batchChecks = results;
      }
    } catch (error) {
      if (
        error instanceof AppException &&
        !(error instanceof InternalServerException)
      ) {
        throw error;
      }
    }
    if (!batchChecks) {
      fallbackCheck =
        this.pathGuard.createOperationChecker?.() ??
        ((paths: readonly string[]) => this.pathGuard.checkMany(paths));
    }

    const statuses: (ProjectDriftStatus | null)[] =
      new Array<ProjectDriftStatus | null>(projects.length).fill(null);

    let cursor = 0;
    const worker = async () => {
      while (cursor < projects.length) {
        const index = cursor++;
        statuses[index] = await this.probeProjectDrift(
          projects[index],
          batchChecks?.[index],
          fallbackCheck,
        );
      }
    };
    const concurrency = Math.min(SCAN_CONCURRENCY, projects.length);
    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    const drifted: IScanVerifyDriftedItem[] = [];
    for (let index = 0; index < projects.length; index++) {
      const status = statuses[index];
      if (status) {
        drifted.push({ path: projects[index].path, status });
      }
    }

    return plainToInstance(ScanVerifyResultEntity, {
      scanId: latest.scanId,
      verifiedAt: new Date().toISOString(),
      checkedCount: projects.length,
      drifted,
    });
  }

  private requireSameLatestScan(baseScanId: string): IStoredScanResult {
    const latest = this.latest;
    if (!latest) throw new NotFoundException('Latest scan');
    if (latest.scanId !== baseScanId) {
      throw new AppException(409, 'The latest scan changed', 'CONFLICT', {
        reason: 'SCAN_CHANGED',
      });
    }
    return latest;
  }

  private async probeDirectoryAndManifest(
    check: PathCheckResult,
    targetPath: string,
    expectedPath: string,
  ): Promise<
    | {
        ok: true;
        realDir: string;
        pkgStats: Awaited<ReturnType<IScanFs['lstat']>>;
      }
    | {
        ok: false;
        driftReason: Exclude<ProjectDriftStatus, 'invalid_manifest'>;
      }
  > {
    const api = pathApi(this.platform);
    if (!check.allowed) {
      if (check.code === 'NOT_FOUND') {
        return { ok: false, driftReason: 'missing_dir' };
      }
      try {
        const dirStats = await scanFs.lstat(targetPath);
        if (dirStats.isSymbolicLink() || !dirStats.isDirectory()) {
          return { ok: false, driftReason: 'changed_type' };
        }
      } catch (statError) {
        const code = errorCode(statError);
        if (code && MISSING_CODES.has(code)) {
          return { ok: false, driftReason: 'missing_dir' };
        }
      }
      return { ok: false, driftReason: 'inaccessible' };
    }

    if (
      check.path.isSymbolicLink ||
      toComparable(check.path.realPath, this.platform) !==
        toComparable(expectedPath, this.platform)
    ) {
      return { ok: false, driftReason: 'changed_type' };
    }

    try {
      const dirStats = await scanFs.lstat(targetPath);
      if (dirStats.isSymbolicLink() || !dirStats.isDirectory()) {
        return { ok: false, driftReason: 'changed_type' };
      }
    } catch (error) {
      const code = errorCode(error);
      if (code && MISSING_CODES.has(code)) {
        return { ok: false, driftReason: 'missing_dir' };
      }
      if (code && INACCESSIBLE_CODES.has(code)) {
        return { ok: false, driftReason: 'inaccessible' };
      }
      throw new InternalServerException('Could not inspect project directory');
    }

    const realDir = check.path.realPath;
    const manifestPath = api.join(realDir, 'package.json');
    let pkgStats: Awaited<ReturnType<IScanFs['lstat']>>;
    try {
      pkgStats = await scanFs.lstat(manifestPath);
    } catch (error) {
      const code = errorCode(error);
      if (code && MISSING_CODES.has(code)) {
        return { ok: false, driftReason: 'missing_manifest' };
      }
      if (code && INACCESSIBLE_CODES.has(code)) {
        return { ok: false, driftReason: 'inaccessible' };
      }
      throw new InternalServerException('Could not inspect project manifest');
    }
    if (pkgStats.isSymbolicLink() || !pkgStats.isFile()) {
      return { ok: false, driftReason: 'changed_type' };
    }
    return { ok: true, realDir, pkgStats };
  }

  private async probeProjectDrift(
    project: IScanProjectMetadata,
    prechecked?: PathCheckResult,
    fallbackCheck?: PathChecker,
  ): Promise<ProjectDriftStatus | null> {
    const api = pathApi(this.platform);
    let check = prechecked;
    if (!check) {
      try {
        check = (await fallbackCheck!([project.path]))[0];
      } catch (error) {
        if (
          error instanceof InternalServerException ||
          !(error instanceof AppException)
        ) {
          try {
            await scanFs.lstat(project.path);
            return 'inaccessible';
          } catch (statError) {
            const code = errorCode(statError);
            if (code && MISSING_CODES.has(code)) return 'missing_dir';
            return 'inaccessible';
          }
        }
        throw error;
      }
    }
    if (!check) return 'inaccessible';

    const probe = await this.probeDirectoryAndManifest(
      check,
      project.path,
      project.path,
    );
    if (!probe.ok) return probe.driftReason;

    if (
      typeof probe.pkgStats.size === 'number' &&
      probe.pkgStats.size > MAX_MANIFEST_BYTES
    ) {
      return 'invalid_manifest';
    }

    const manifestPath = api.join(probe.realDir, 'package.json');
    let content: string;
    try {
      content = await scanFs.readFile(
        manifestPath,
        new AbortController().signal,
      );
    } catch (error) {
      const code = errorCode(error);
      if (code && MISSING_CODES.has(code)) return 'missing_manifest';
      if (code && INACCESSIBLE_CODES.has(code)) return 'inaccessible';
      throw new InternalServerException('Could not read project manifest');
    }
    return isPlainManifestObject(content) ? null : 'invalid_manifest';
  }

  private findProjectIndex(
    projects: readonly IScanProjectMetadata[],
    resolved: string,
    realPath?: string,
  ): number {
    const resolvedKey = toComparable(resolved, this.platform);
    const realKey = realPath ? toComparable(realPath, this.platform) : null;
    return projects.findIndex((project) => {
      const key = toComparable(project.path, this.platform);
      return key === resolvedKey || (realKey !== null && key === realKey);
    });
  }

  private overlayProject(project: IScanProjectMetadata): IScannedProject {
    const size = project.nodeModules.exists
      ? this.diskUsage.peekCompletedSize(project.nodeModules.path)
      : null;
    return {
      ...structuredClone(project),
      nodeModules: {
        ...project.nodeModules,
        sizeBytes: size?.sizeBytes ?? null,
        sizeMeasuredAt: size?.measuredAt ?? null,
      },
    };
  }

  applyDeletions(deletedPaths: readonly string[]): void {
    if (!this.latest || deletedPaths.length === 0) return;
    const deleted = new Set(
      deletedPaths.map((path) => toComparable(path, this.platform)),
    );
    const isDeleted = (path: string): boolean => {
      const comparable = toComparable(path, this.platform);
      for (const parent of deleted) {
        if (isSameOrInside(comparable, parent, this.platform)) return true;
      }
      return false;
    };
    let changed = false;
    const projects = this.latest.projects
      .filter((project) => {
        const manifest = toComparable(
          pathApi(this.platform).join(project.path, 'package.json'),
          this.platform,
        );
        if (isDeleted(project.path) || deleted.has(manifest)) {
          changed = true;
          return false;
        }
        return true;
      })
      .map((project) => {
        if (project.nodeModules.exists && isDeleted(project.nodeModules.path)) {
          changed = true;
          return {
            ...project,
            nodeModules: { ...project.nodeModules, exists: false },
          };
        }
        return project;
      });
    const orphanNodeModules = this.latest.orphanNodeModules.filter((orphan) => {
      if (isDeleted(orphan.path)) {
        changed = true;
        return false;
      }
      return true;
    });
    if (!changed) return;
    const result: IStoredScanResult = {
      ...this.latest,
      projects,
      orphanNodeModules,
    };
    this.latest = result;
    void this.cache
      .save({
        schemaVersion: 1,
        key: this.configuration().key,
        result: structuredClone(result),
      })
      .catch((error: unknown) =>
        this.logger.warn('Could not save scan cache', error),
      );
  }

  private requireScan(scanId: string): IActiveScan {
    if (!this.current || this.current.job.scanId !== scanId) {
      throw new NotFoundException('Scan', scanId);
    }
    return this.current;
  }

  private isRunning(active: IActiveScan): boolean {
    return this.current === active && active.job.status === 'running';
  }

  private async run(active: IActiveScan): Promise<void> {
    const roots =
      active.roots.kind === 'paths'
        ? active.roots.paths
        : await this.detector.listFixedDrives();
    if (!this.isRunning(active)) return;
    // Chụp denylist một lần cho cả lần quét; lỗi → failed (fail closed).
    const isProtected = await this.pathGuard.createProtectedTreeMatcher();
    if (!this.isRunning(active)) return;
    const snapshot = await this.walker(
      roots,
      active.key.maxDepth,
      active.controller.signal,
      {
        platform: this.platform,
        fs: scanFs,
        isInsideProtectedTree: (directory) =>
          Promise.resolve(isProtected(directory)),
        onProgress: (progress) => {
          if (this.isRunning(active)) active.job.progress = { ...progress };
        },
        onSkipped: (directory, error) => {
          if (this.isRunning(active))
            this.logger.debug({
              message: 'Skipped scan directory',
              directory,
              error,
            });
        },
      },
    );
    if (this.isRunning(active)) this.finish(active, 'completed', snapshot);
    else if (this.current === active && active.job.status === 'timed_out') {
      // Chỉ publish snapshot thực sự do walker trả về sau abort.
      this.publish(active, 'timed_out', snapshot);
    }
  }

  private finish(
    active: IActiveScan,
    status: Exclude<ScanStatus, 'running'>,
    snapshot?: IWalkSnapshot,
  ): void {
    if (!this.isRunning(active)) return;
    if (active.readToken) {
      this.gate.leaveRead(active.readToken);
      active.readToken = undefined;
    }
    active.job.status = status;
    active.job.partial = status !== 'completed';
    active.job.finishedAt = new Date().toISOString();
    clearTimeout(active.timer);
    active.timer = undefined;
    if (status === 'completed' && snapshot) {
      active.job.progress = { ...snapshot.progress };
      this.publish(active, status, snapshot);
    }
    active.controller.abort();
  }

  private publish(
    active: IActiveScan,
    status: 'completed' | 'timed_out',
    snapshot: IWalkSnapshot,
  ): void {
    const result: IStoredScanResult = {
      scanId: active.job.scanId,
      status,
      partial: status === 'timed_out',
      roots: snapshot.roots,
      maxDepth: active.key.maxDepth,
      startedAt: active.job.startedAt,
      finishedAt: active.job.finishedAt!,
      skippedCount: snapshot.progress.skippedCount,
      projects: snapshot.projects,
      orphanNodeModules: snapshot.orphanNodeModules,
    };
    this.latest = structuredClone(result);
    void this.cache
      .save({
        schemaVersion: 1,
        key: structuredClone(active.key),
        result: structuredClone(result),
      })
      .catch((error: unknown) =>
        this.logger.warn('Could not save scan cache', error),
      );
  }

  async onModuleDestroy(): Promise<void> {
    for (const unsubscribe of this.unsubscribers) unsubscribe();
    this.unsubscribers.length = 0;
    if (this.current) this.finish(this.current, 'cancelled');
    await Promise.resolve();
    await this.cache.flush();
  }
}
