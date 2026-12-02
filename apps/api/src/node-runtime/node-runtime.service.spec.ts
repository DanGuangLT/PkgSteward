import {
  AppException,
  ForbiddenException,
  NotFoundException,
  ValidationException,
} from '@/common/exceptions/app.exception';
import type {
  IGuardedPath,
  PathCheckResult,
} from '@/core/path-guard/interfaces/path-guard.types';
import type { PathGuardService } from '@/core/path-guard/path-guard.service';
import type { ScannerService } from '@/scanner/scanner.service';
import type { IScanResult } from '@/scanner/interfaces/scanner.types';
import { NodeRuntimeService } from '@/node-runtime/node-runtime.service';
import type { ProbeExecRunner } from '@/node-runtime/probes/node-manager.probe';
import type { ProjectConfigReader } from '@/node-runtime/node-runtime.service';

describe('NodeRuntimeService', () => {
  const makeGuarded = (dir: string): IGuardedPath => ({
    inputPath: dir,
    resolvedPath: dir,
    realPath: dir,
    isSymbolicLink: false,
  });

  it('returns clean overview with scanId=null and empty projects when no scan is cached', async () => {
    const scanner = {
      getLatest: jest.fn(() => {
        throw new NotFoundException('Latest scan');
      }),
    } as unknown as ScannerService;

    const pathGuard = {
      check: jest.fn(),
      checkMany: jest.fn(),
      assertAllowed: jest.fn(),
    } as unknown as PathGuardService;

    const probeRunner: ProbeExecRunner = jest.fn(() =>
      Promise.resolve({
        exitCode: 1,
        stdout: '',
        failed: true,
        timedOut: false,
      }),
    );

    const service = new NodeRuntimeService(
      scanner,
      pathGuard,
      probeRunner,
      jest.fn(),
      jest.fn(() => Promise.resolve(true)),
    );

    const overview = await service.getOverview(false);

    expect(overview.scanId).toBeNull();
    expect(overview.skippedDriftedCount).toBe(0);
    expect(overview.projects).toEqual([]);
    expect(overview.counts).toEqual({
      total: 0,
      compatible: 0,
      mismatch: 0,
      unknown: 0,
      undeclared: 0,
    });
    expect(overview.managers.every((m) => !m.detected)).toBe(true);
    expect(overview.activeNodeVersion).toBe(process.versions.node);
  });

  it('caches manager probes for 30s TTL and bypasses cache on refresh=true', async () => {
    const latest: IScanResult = {
      scanId: 'scan-1',
      status: 'completed',
      partial: false,
      roots: ['D:\\Projects'],
      maxDepth: 0,
      startedAt: '2026-11-24T00:00:00.000Z',
      finishedAt: '2026-11-24T00:00:01.000Z',
      skippedCount: 0,
      orphanNodeModules: [],
      projects: [
        {
          path: 'D:\\Projects\\allowed-a',
          name: 'allowed-a',
          packageManager: 'pnpm',
          hasLockfile: true,
          lastActivityAt: '2026-11-24T00:00:00.000Z',
          nodeModules: {
            exists: true,
            path: 'D:\\Projects\\allowed-a\\node_modules',
            sizeBytes: null,
            sizeMeasuredAt: null,
          },
        },
        {
          path: 'D:\\Projects\\gone-b',
          name: 'gone-b',
          packageManager: 'npm',
          hasLockfile: true,
          lastActivityAt: '2026-11-24T00:00:00.000Z',
          nodeModules: {
            exists: false,
            path: 'D:\\Projects\\gone-b\\node_modules',
            sizeBytes: null,
            sizeMeasuredAt: null,
          },
        },
      ],
    };

    const scanner = {
      getLatest: jest.fn(() => latest),
    } as unknown as ScannerService;

    const check = jest.fn();
    const checkMany = jest.fn(
      (paths: readonly string[]): Promise<PathCheckResult[]> =>
        Promise.resolve(
          paths.map((p): PathCheckResult => {
            if (p.endsWith('allowed-a')) {
              return { allowed: true, path: makeGuarded(p) };
            }
            return {
              allowed: false,
              code: 'NOT_FOUND',
              message: 'missing',
            };
          }),
        ),
    );
    const pathGuard = {
      check,
      checkMany,
      assertAllowed: jest.fn(),
    } as unknown as PathGuardService;

    const probeRunner = jest.fn<
      ReturnType<ProbeExecRunner>,
      Parameters<ProbeExecRunner>
    >((file) => {
      if (file === 'nvm') {
        return Promise.resolve({
          exitCode: 0,
          stdout: '* 24.19.0\n  20.18.1\n',
          failed: false,
          timedOut: false,
        });
      }
      return Promise.resolve({
        exitCode: 1,
        stdout: '',
        failed: true,
        timedOut: false,
      });
    });

    const readConfig: ProjectConfigReader = jest.fn(() =>
      Promise.resolve({
        packageName: 'allowed-a',
        manifestState: 'ok' as const,
        requirements: [
          {
            source: '.nvmrc' as const,
            raw: '20.18.1',
            normalizedRange: '20.18.1',
            suggestedVersion: '20.18.1',
          },
        ],
      }),
    );

    const service = new NodeRuntimeService(
      scanner,
      pathGuard,
      probeRunner,
      readConfig,
      jest.fn(() => Promise.resolve(true)),
    );

    const first = await service.getOverview(false);
    expect(probeRunner).toHaveBeenCalledTimes(3);
    expect(checkMany).toHaveBeenCalledTimes(1);
    expect(checkMany).toHaveBeenCalledWith([
      'D:\\Projects\\allowed-a',
      'D:\\Projects\\gone-b',
    ]);
    expect(check).not.toHaveBeenCalled();
    expect(first.scanId).toBe('scan-1');
    expect(first.skippedDriftedCount).toBe(1);
    expect(first.projects).toHaveLength(1);
    expect(first.projects[0]?.manifestState).toBe('ok');
    expect(first.counts.total).toBe(1);
    expect(first.installedVersions).toEqual(['24.19.0', '20.18.1']);

    await service.getOverview(false);
    expect(probeRunner).toHaveBeenCalledTimes(3);
    expect(checkMany).toHaveBeenCalledTimes(2);

    await service.getOverview(true);
    expect(probeRunner).toHaveBeenCalledTimes(6);
    expect(checkMany).toHaveBeenCalledTimes(3);
  });

  it('enforces PathGuardService and directory validation on getProjectDetail', async () => {
    const scanner = {
      getLatest: jest.fn(),
    } as unknown as ScannerService;

    const pathGuard = {
      check: jest.fn(),
      checkMany: jest.fn(),
      assertAllowed: jest.fn((rawPath: string) => {
        if (rawPath.includes('file.txt')) {
          return Promise.resolve(makeGuarded(rawPath));
        }
        if (rawPath.includes('valid')) {
          return Promise.resolve(makeGuarded(rawPath));
        }
        return Promise.reject(new NotFoundException('Path', rawPath));
      }),
    } as unknown as PathGuardService;

    const probeRunner: ProbeExecRunner = jest.fn(() =>
      Promise.resolve({
        exitCode: 1,
        stdout: '',
        failed: true,
        timedOut: false,
      }),
    );

    const readConfig: ProjectConfigReader = jest.fn(() =>
      Promise.resolve({
        packageName: 'valid-app',
        manifestState: 'ok' as const,
        requirements: [
          {
            source: 'package.json#engines.node' as const,
            raw: '>=22.18',
            normalizedRange: '>=22.18.0',
            suggestedVersion: '22.18.0',
          },
        ],
      }),
    );

    const isDir = jest.fn((p: string) =>
      Promise.resolve(!p.includes('file.txt')),
    );

    const service = new NodeRuntimeService(
      scanner,
      pathGuard,
      probeRunner,
      readConfig,
      isDir,
    );

    await expect(
      service.getProjectDetail('D:\\Projects\\missing'),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
      details: { reason: 'PROJECT_DIR_MISSING' },
    });
    await expect(
      service.getProjectDetail('D:\\Projects\\file.txt'),
    ).rejects.toThrow(ValidationException);

    const detail = await service.getProjectDetail('D:\\Projects\\valid');
    expect(detail.project.name).toBe('valid-app');
    expect(detail.project.manifestState).toBe('ok');
    expect(detail.project.requirements).toHaveLength(1);
  });

  it('counts missing, denied, symlinked, redirected realPath, and non-directory scanned projects into skippedDriftedCount and surfaces manifestState', async () => {
    const makeScanned = (path: string, name: string) => ({
      path,
      name,
      packageManager: 'npm' as const,
      hasLockfile: true,
      lastActivityAt: '2026-11-24T00:00:00.000Z',
      nodeModules: {
        exists: false,
        path: `${path}\\node_modules`,
        sizeBytes: null,
        sizeMeasuredAt: null,
      },
    });

    const latest: IScanResult = {
      scanId: 'scan-drift',
      status: 'completed',
      partial: false,
      roots: ['D:\\Projects'],
      maxDepth: 0,
      startedAt: '2026-11-24T00:00:00.000Z',
      finishedAt: '2026-11-24T00:00:01.000Z',
      skippedCount: 0,
      orphanNodeModules: [],
      projects: [
        makeScanned('D:\\Projects\\missing-dir', 'missing-dir'),
        makeScanned('D:\\Projects\\denied-dir', 'denied-dir'),
        makeScanned('D:\\Projects\\symlink-dir', 'symlink-dir'),
        makeScanned('D:\\Projects\\junction-ancestor', 'junction-ancestor'),
        makeScanned('D:\\Projects\\replaced-with-file', 'replaced-with-file'),
        makeScanned('D:\\Projects\\missing-manifest', 'missing-manifest'),
        makeScanned('D:\\Projects\\invalid-manifest', 'invalid-manifest'),
      ],
    };

    const scanner = {
      getLatest: jest.fn(() => latest),
    } as unknown as ScannerService;

    const checkMany = jest.fn(
      (paths: readonly string[]): Promise<PathCheckResult[]> =>
        Promise.resolve(
          paths.map((p): PathCheckResult => {
            if (p.endsWith('missing-dir')) {
              return { allowed: false, code: 'NOT_FOUND', message: 'missing' };
            }
            if (p.endsWith('denied-dir')) {
              return {
                allowed: false,
                code: 'OUTSIDE_ALLOWLIST',
                message: 'denied',
              };
            }
            if (p.endsWith('symlink-dir')) {
              return {
                allowed: true,
                path: { ...makeGuarded(p), isSymbolicLink: true },
              };
            }
            if (p.endsWith('junction-ancestor')) {
              return {
                allowed: true,
                path: {
                  ...makeGuarded(p),
                  realPath: 'D:\\Other\\real-target',
                },
              };
            }
            return { allowed: true, path: makeGuarded(p) };
          }),
        ),
    );
    const pathGuard = {
      check: jest.fn(),
      checkMany,
      assertAllowed: jest.fn(),
    } as unknown as PathGuardService;

    const probeRunner: ProbeExecRunner = jest.fn(() =>
      Promise.resolve({
        exitCode: 1,
        stdout: '',
        failed: true,
        timedOut: false,
      }),
    );

    const readConfig: ProjectConfigReader = jest.fn((dir) => {
      if (dir.endsWith('missing-manifest')) {
        return Promise.resolve({
          packageName: null,
          manifestState: 'missing_manifest',
          requirements: [],
        });
      }
      return Promise.resolve({
        packageName: null,
        manifestState: 'invalid_manifest',
        requirements: [],
      });
    });

    const isDir = jest.fn((p: string) =>
      Promise.resolve(!p.endsWith('replaced-with-file')),
    );

    const service = new NodeRuntimeService(
      scanner,
      pathGuard,
      probeRunner,
      readConfig,
      isDir,
    );

    const overview = await service.getOverview(false);

    expect(overview.skippedDriftedCount).toBe(5);
    expect(overview.counts.total).toBe(2);
    expect(overview.counts.undeclared).toBe(2);
    expect(
      overview.projects.map((p) => ({
        name: p.name,
        status: p.status,
        manifestState: p.manifestState,
      })),
    ).toEqual([
      {
        name: 'missing-manifest',
        status: 'undeclared',
        manifestState: 'missing_manifest',
      },
      {
        name: 'invalid-manifest',
        status: 'undeclared',
        manifestState: 'invalid_manifest',
      },
    ]);
  });

  it('rethrows generic 404 NOT_FOUND AppException as PROJECT_DIR_MISSING and preserves ForbiddenException and ValidationException in getProjectDetail', async () => {
    const scanner = { getLatest: jest.fn() } as unknown as ScannerService;
    const pathGuard = {
      check: jest.fn(),
      checkMany: jest.fn(),
      assertAllowed: jest.fn((rawPath: string) => {
        if (rawPath.includes('generic-404')) {
          return Promise.reject(
            new AppException(404, 'Not found', 'NOT_FOUND'),
          );
        }
        if (rawPath.includes('forbidden')) {
          return Promise.reject(new ForbiddenException('Path is protected'));
        }
        if (rawPath.includes('invalid-input')) {
          return Promise.reject(new ValidationException('Bad path'));
        }
        return Promise.resolve(makeGuarded(rawPath));
      }),
    } as unknown as PathGuardService;

    const probeRunner: ProbeExecRunner = jest.fn(() =>
      Promise.resolve({
        exitCode: 1,
        stdout: '',
        failed: true,
        timedOut: false,
      }),
    );

    const readConfig: ProjectConfigReader = jest.fn(() =>
      Promise.resolve({
        packageName: null,
        manifestState: 'missing_manifest',
        requirements: [],
      }),
    );

    const service = new NodeRuntimeService(
      scanner,
      pathGuard,
      probeRunner,
      readConfig,
      jest.fn(() => Promise.resolve(true)),
    );

    await expect(
      service.getProjectDetail('D:\\Projects\\generic-404'),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: 'NOT_FOUND',
      details: { reason: 'PROJECT_DIR_MISSING' },
    });
    await expect(
      service.getProjectDetail('D:\\Projects\\forbidden'),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      service.getProjectDetail('D:\\Projects\\invalid-input'),
    ).rejects.toThrow(ValidationException);

    const detail = await service.getProjectDetail('D:\\Projects\\no-pkg');
    expect(detail.project.manifestState).toBe('missing_manifest');
    expect(detail.project.status).toBe('undeclared');
  });
});
