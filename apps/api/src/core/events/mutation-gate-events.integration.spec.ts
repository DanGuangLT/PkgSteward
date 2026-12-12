import { ConfigService } from '@nestjs/config';
import type { BigIntStats, Dirent } from 'node:fs';
import { pathApi, toPathPlatform } from '@/common/utils/path.util';
import { DomainEventsService } from '@/core/events/domain-events.service';
import type { IDiskFs } from '@/core/fs/disk-fs';
import { MutationGateService } from '@/core/mutation-gate/mutation-gate.service';
import type { PathGuardService } from '@/core/path-guard/path-guard.service';
import { DiskUsageCache } from '@/disk-usage/cache/disk-usage-cache';
import { DiskUsageService } from '@/disk-usage/disk-usage.service';
import type { IDiskUsageJob } from '@/disk-usage/interfaces/disk-usage.types';
import type { IDriveDetector } from '@/platform/interfaces/drive-detector.interface';
import type { IProjectsRuntime } from '@/projects/interfaces/projects.runtime';
import type {
  IAnalysisResult,
  IProjectInput,
  ProjectScanSnapshot,
} from '@/projects/interfaces/projects.types';
import { ProjectsService } from '@/projects/projects.service';
import { readProjectInput } from '@/core/toolchain/project-input';
import { buildProjectInventory } from '@/projects/analysis/project-inventory';
import { ScannerCache } from '@/scanner/cache/scanner-cache';
import type { IWalkSnapshot } from '@/scanner/interfaces/scanner.types';
import { ScannerService } from '@/scanner/scanner.service';

jest.mock('@/core/toolchain/project-input', () => ({
  readProjectInput: jest.fn(),
}));
jest.mock('@/projects/analysis/project-inventory', () => ({
  buildProjectInventory: jest.fn(),
}));

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

const flushPromises = async () => {
  for (let i = 0; i < 24; i += 1) {
    await Promise.resolve();
  }
};

const PLATFORM = toPathPlatform();
const PATH_OPS = pathApi(PLATFORM);
const ROOT_PATH = PATH_OPS.resolve('/test-gate');
const PROJECT_PATH = PATH_OPS.join(ROOT_PATH, 'app');
const MODULES_PATH = PATH_OPS.join(PROJECT_PATH, 'node_modules');

describe('MutationGate + DomainEvents integration (Gate vs Event ordering)', () => {
  const createHarness = () => {
    const gate = new MutationGateService();
    const events = new DomainEventsService();

    const scanDeferred = deferred<IWalkSnapshot>();
    const diskDeferred = deferred<IDiskUsageJob>();
    const analysisDeferred = deferred<IAnalysisResult>();

    const pathGuard = {
      check: jest.fn(() =>
        Promise.resolve({
          allowed: true,
          path: {
            inputPath: PROJECT_PATH,
            resolvedPath: PROJECT_PATH,
            realPath: MODULES_PATH,
            isSymbolicLink: false,
          },
        }),
      ),
      checkMany: jest.fn((paths: readonly string[]) =>
        Promise.resolve(
          paths.map((p) => ({
            allowed: true,
            path: {
              inputPath: p,
              resolvedPath: p,
              realPath: p,
              isSymbolicLink: false,
            },
          })),
        ),
      ),
      assertAllowed: jest.fn((p: string) =>
        Promise.resolve({
          inputPath: p,
          resolvedPath: p,
          realPath: p,
          isSymbolicLink: false,
        }),
      ),
      createOperationChecker: jest.fn(),
      createProtectedTreeMatcher: jest.fn(() => Promise.resolve(() => false)),
      isInsideProtectedTree: jest.fn(() => Promise.resolve(false)),
    } as unknown as PathGuardService;

    const emptyEntries = (): AsyncIterable<Dirent> => ({
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.resolve({ done: true as const, value: undefined }),
      }),
    });

    const diskFs: IDiskFs = {
      lstat: jest.fn(() =>
        Promise.resolve({
          mtimeNs: 10n,
          isDirectory: () => true,
        } as BigIntStats),
      ),
      realpath: jest.fn((p: string) => Promise.resolve(p)),
      entries: jest.fn(() => emptyEntries()),
    };

    const diskCache = new DiskUsageCache();
    const diskClearSpy = jest.spyOn(diskCache, 'clear');
    const diskWalker = jest.fn(() => diskDeferred.promise);
    const diskUsage = new DiskUsageService(
      pathGuard,
      diskWalker,
      diskFs,
      diskCache,
      gate,
      undefined,
      events,
    );

    const scannerCache = {
      load: jest.fn(() => Promise.resolve(null)),
      save: jest.fn(() => Promise.resolve()),
      flush: jest.fn(() => Promise.resolve()),
      clear: jest.fn(() => Promise.resolve()),
    } as unknown as ScannerCache;
    const detector: IDriveDetector = {
      listFixedDrives: jest.fn(() => Promise.resolve([ROOT_PATH])),
    };
    const scanWalker = jest.fn(() => scanDeferred.promise);
    const scanner = new ScannerService(
      new ConfigService({
        SCAN_ROOT_PATHS: ROOT_PATH,
        MAX_SCAN_DEPTH: 0,
      }),
      pathGuard,
      detector,
      scanWalker,
      scannerCache,
      diskUsage,
      gate,
      undefined,
      events,
    );

    const projectInput: IProjectInput = {
      path: PROJECT_PATH,
      requestPath: PROJECT_PATH,
      scanId: 'scan-1',
      inputHash: 'hash-1',
      readAt: '2026-12-12T00:00:00.000Z',
      manager: 'npm',
      lock: { name: 'package-lock.json', text: '{}' },
      registryPolicy: null,
      warningCodes: [],
      manifest: {
        name: 'app',
        version: '1.0.0',
        packageManager: 'npm@11.0.0',
        dependencies: [],
        scripts: [],
      },
    };
    jest.mocked(readProjectInput).mockImplementation((_path, scan) =>
      Promise.resolve({
        ...projectInput,
        scanId: scan?.scanId ?? 'scan-1',
      }),
    );
    jest.mocked(buildProjectInventory).mockResolvedValue({
      coverage: 'complete',
      direct: new Map(),
      directBySpec: new Map(),
      packages: [],
      warningCodes: [],
      failureCode: null,
    });

    const scanSnapshot: ProjectScanSnapshot = {
      scanId: 'scan-1',
      projects: [
        {
          path: PROJECT_PATH,
          name: 'app',
          packageManager: 'npm',
          hasLockfile: true,
          lastActivityAt: '2026-12-12T00:00:00.000Z',
          nodeModules: {
            exists: true,
            path: MODULES_PATH,
            sizeBytes: null,
            sizeMeasuredAt: null,
          },
        },
      ],
    };

    const projectRuntime: IProjectsRuntime = {
      input: {
        platform: PLATFORM,
        fs: {
          lstat: jest.fn(),
          realpath: jest.fn((p: string) => Promise.resolve(p)),
          readChunks: jest.fn(),
        },
        assertAllowed: () => Promise.resolve(PROJECT_PATH),
        now: () => new Date(),
      },
      lifecycle: {
        getLatest: () => scanner.getLatest() ?? scanSnapshot,
        assertIdle: () => gate.assertIdle(),
        enterRead: () => gate.enterRead(),
        leaveRead: (token) => gate.leaveRead(token),
        peekCompletedSize: (canonicalPath) =>
          diskUsage.peekCompletedSize(canonicalPath),
        now: () => new Date(),
        timeoutMs: undefined,
      },
      registry: {
        getPackageMetadata: jest.fn(),
        getBulkAdvisories: jest.fn(),
      },
      analyze: jest.fn(() => analysisDeferred.promise),
    };
    const projects = new ProjectsService(projectRuntime, events);

    return {
      gate,
      events,
      scanner,
      diskUsage,
      diskCache,
      diskClearSpy,
      scannerCache,
      projects,
      scanDeferred,
      diskDeferred,
      analysisDeferred,
      modulesPath: MODULES_PATH,
    };
  };

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('tracks independent and overlapping reader leases across Scanner, DiskUsage, and Projects', async () => {
    const h = createHarness();
    expect(h.gate.hasActiveReaders()).toBe(false);

    const scan = h.scanner.startScan();
    expect(h.gate.hasActiveReaders()).toBe(true);

    const diskPromise = h.diskUsage.start({ path: MODULES_PATH });
    await flushPromises();
    const disk = await diskPromise;
    expect(h.gate.hasActiveReaders()).toBe(true);

    h.scanDeferred.resolve({
      roots: [ROOT_PATH],
      progress: { visitedDirs: 1, foundProjects: 1, skippedCount: 0 },
      projects: [
        {
          path: PROJECT_PATH,
          name: 'app',
          packageManager: 'npm',
          hasLockfile: true,
          lastActivityAt: '2026-12-12T00:00:00.000Z',
          nodeModules: {
            exists: true,
            path: MODULES_PATH,
            sizeBytes: null,
          },
        },
      ],
      orphanNodeModules: [],
    });
    await flushPromises();
    expect(h.scanner.getScan(scan.scanId).status).toBe('completed');
    // DiskUsage still holds its reader lease until cancelled/completed.
    expect(h.gate.hasActiveReaders()).toBe(true);

    const analysis = await h.projects.start({ path: PROJECT_PATH });
    expect(h.gate.hasActiveReaders()).toBe(true);

    h.diskUsage.cancel(disk.jobId);
    expect(h.gate.hasActiveReaders()).toBe(true);

    h.projects.cancel(analysis.jobId);
    expect(h.gate.hasActiveReaders()).toBe(false);
  });

  it('dispatches all post-mutation invalidation events without conflict while a write lock is held (Refinement 2)', async () => {
    const h = createHarness();

    // Seed scanner latest snapshot + completed disk cache + completed analysis job.
    h.scanner.startScan();
    h.scanDeferred.resolve({
      roots: [ROOT_PATH],
      progress: { visitedDirs: 1, foundProjects: 1, skippedCount: 0 },
      projects: [
        {
          path: PROJECT_PATH,
          name: 'app',
          packageManager: 'npm',
          hasLockfile: true,
          lastActivityAt: '2026-12-12T00:00:00.000Z',
          nodeModules: {
            exists: true,
            path: MODULES_PATH,
            sizeBytes: null,
          },
        },
      ],
      orphanNodeModules: [],
    });
    await flushPromises();

    const diskStart = await h.diskUsage.start({ path: MODULES_PATH });
    await flushPromises();
    h.diskDeferred.resolve({
      ...h.diskUsage.get(diskStart.jobId),
      status: 'completed',
      phase: 'measuring',
      partial: false,
      stopReason: null,
      sizeBytes: 128,
      fileCount: 2,
      finishedAt: '2026-12-12T00:01:00.000Z',
      measuredAt: '2026-12-12T00:01:00.000Z',
    });
    await flushPromises();

    const analysisStart = await h.projects.start({ path: PROJECT_PATH });
    h.analysisDeferred.resolve({
      outdated: {
        state: 'complete',
        items: [],
        warningCodes: [],
        failureCode: null,
        checkedCount: 0,
        totalCount: 0,
      },
      audit: {
        state: 'complete',
        items: [],
        warningCodes: [],
        failureCode: null,
        checkedCount: 0,
        totalCount: 0,
      },
      partial: false,
      warningCodes: [],
    });
    await flushPromises();
    expect(h.projects.get(analysisStart.jobId).stale).toBe(false);

    // Hold the write lock while dispatching EVERY invalidation event.
    const writeToken = h.gate.tryEnter()!;
    expect(h.gate.isBusy()).toBe(true);

    const refreshSpy = jest
      .spyOn(h.scanner, 'refreshProject')
      .mockResolvedValue(undefined);
    await h.events.emitAsync('npm-runner.refresh-project', {
      path: PROJECT_PATH,
    });
    expect(refreshSpy).toHaveBeenCalledWith(PROJECT_PATH);

    h.events.emitSync('npm-runner.clear-disk-usage', {});
    expect(h.diskClearSpy).toHaveBeenCalledTimes(1);

    h.events.emitSync('npm-runner.stale-analysis', {
      scope: 'project',
      path: PROJECT_PATH,
    });
    expect(h.projects.get(analysisStart.jobId).stale).toBe(true);

    await h.events.emitAsync('package-managers.pin-mutated', {
      path: PROJECT_PATH,
    });
    expect(refreshSpy).toHaveBeenCalledTimes(2);

    await h.events.emitBestEffortAsync('file-ops.paths-deleted', {
      deletedPaths: [PROJECT_PATH],
    });
    expect(h.scanner.getLatest().projects).toHaveLength(0);
    expect(h.diskClearSpy).toHaveBeenCalledTimes(2);

    await h.events.emitAsync('settings.scan-scope-changed', {});
    expect(
      (h.scannerCache.clear as jest.Mock).mock.calls.length,
    ).toBeGreaterThanOrEqual(1);
    expect(h.diskClearSpy).toHaveBeenCalledTimes(3);

    // Write lock remains undisturbed throughout event dispatch until explicitly released.
    expect(h.gate.isBusy()).toBe(true);
    h.gate.leave(writeToken);
    expect(h.gate.isBusy()).toBe(false);

    // Shutdown cleanly unsubscribes all registered listeners.
    await h.scanner.onModuleDestroy();
    h.diskUsage.onModuleDestroy();
    h.projects.onModuleDestroy();

    expect(
      (
        await h.events.emitBestEffortAsync('file-ops.paths-deleted', {
          deletedPaths: [],
        })
      ).handlerCount,
    ).toBe(0);
    expect(
      (await h.events.emitBestEffortAsync('settings.scan-scope-changed', {}))
        .handlerCount,
    ).toBe(0);
    expect(
      (
        await h.events.emitBestEffortAsync('npm-runner.refresh-project', {
          path: PROJECT_PATH,
        })
      ).handlerCount,
    ).toBe(0);
  });
});
