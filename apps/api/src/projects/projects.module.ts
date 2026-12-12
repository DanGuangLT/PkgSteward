import { Module, RequestMethod } from '@nestjs/common';
import type { MiddlewareConsumer, NestModule } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { noStoreMiddleware } from '@/common/middleware/no-store.middleware';
import { NotFoundException } from '@/common/exceptions/app.exception';
import { toPathPlatform } from '@/common/utils/path.util';
import { EXTERNAL_ENDPOINTS } from '@/config/external-endpoints';
import { parseScanRootPaths } from '@/config/environment/scan-roots';
import { MutationGateService } from '@/core/mutation-gate/mutation-gate.service';
import type { IMutationGateService } from '@/core/mutation-gate/interfaces/mutation-gate.types';
import { PathGuardService } from '@/core/path-guard/path-guard.service';
import type { IPathGuardService } from '@/core/path-guard/interfaces/path-guard.service.interface';
import { RuntimeConfigService } from '@/core/runtime-config/runtime-config.service';
import { DomainEventsModule } from '@/core/events/domain-events.module';
import { DiskUsageModule } from '@/disk-usage/disk-usage.module';
import { DiskUsageService } from '@/disk-usage/disk-usage.service';
import { ScannerModule } from '@/scanner/scanner.module';
import { ScannerService } from '@/scanner/scanner.service';
import type {
  IProjectRegistry,
  IProjectsRuntime,
  ProjectAnalyzer,
} from '@/projects/interfaces/projects.runtime';
import type {
  IProjectDetail,
  IProjectFs,
  ProjectScanSnapshot,
} from '@/projects/interfaces/projects.types';
import {
  analyzeProject,
  PROJECT_ANALYZER,
} from '@/projects/analysis/project-analysis';
import { createProjectFs } from '@/core/toolchain/project-fs';
import {
  ProjectRegistry,
  PROJECT_REGISTRY,
} from '@/core/npm-registry/project-registry';
import { ProjectsController } from '@/projects/projects.controller';
import {
  PROJECT_FS,
  PROJECT_RUNTIME,
  ProjectsService,
} from '@/projects/projects.service';

export { PROJECT_ANALYZER, PROJECT_REGISTRY };

export const createProjectRegistry = (
  runtimeConfig?: Pick<RuntimeConfigService, 'getExternalEndpoints'>,
): IProjectRegistry =>
  new ProjectRegistry(
    fetch,
    undefined,
    () => runtimeConfig?.getExternalEndpoints() ?? EXTERNAL_ENDPOINTS,
  );

export const createProjectsRuntime = (
  fs: IProjectFs,
  registry: IProjectRegistry,
  analyze: ProjectAnalyzer,
  scanner: { getLatest: () => ProjectScanSnapshot | null | undefined },
  gate: Pick<IMutationGateService, 'assertIdle'> &
    Partial<Pick<IMutationGateService, 'enterRead' | 'leaveRead'>>,
  disk: { peekCompletedSize: (path: string) => IProjectDetail['diskUsage'] },
  guard: Pick<IPathGuardService, 'assertAllowed'>,
  config: ConfigService,
  runtimeConfig?: Pick<RuntimeConfigService, 'getNpmCommandTimeoutMs'> &
    Partial<
      Pick<RuntimeConfigService, 'getScanRootPathsRaw' | 'getExternalEndpoints'>
    >,
): IProjectsRuntime => {
  const configured = config?.get?.<number | string>('NPM_COMMAND_TIMEOUT_MS');
  const fallbackTimeoutMs =
    configured === undefined || configured === ''
      ? undefined
      : Number(configured);
  const platform = toPathPlatform();
  return {
    input: {
      platform,
      fs,
      get scanRoots() {
        const raw = runtimeConfig?.getScanRootPathsRaw
          ? runtimeConfig.getScanRootPathsRaw()
          : config?.get?.<string>('SCAN_ROOT_PATHS');
        const parsed = parseScanRootPaths(raw, platform);
        return parsed.kind === 'paths' ? parsed.paths : ['*'];
      },
      assertAllowed: async (path) => (await guard.assertAllowed(path)).realPath,
      now: () => new Date(),
    },
    lifecycle: {
      getLatest: () => {
        const latest = scanner.getLatest();
        if (!latest) throw new NotFoundException('Latest scan');
        return latest;
      },
      assertIdle: () => gate.assertIdle(),
      ...(gate.enterRead && gate.leaveRead
        ? {
            enterRead: () => gate.enterRead!(),
            leaveRead: (token: symbol) => gate.leaveRead!(token),
          }
        : {}),
      peekCompletedSize: (path) => disk.peekCompletedSize(path),
      now: () => new Date(),
      get timeoutMs() {
        return runtimeConfig
          ? runtimeConfig.getNpmCommandTimeoutMs()
          : fallbackTimeoutMs;
      },
      getEndpoints: () =>
        runtimeConfig?.getExternalEndpoints?.() ?? EXTERNAL_ENDPOINTS,
    },
    registry,
    analyze,
  };
};

@Module({
  imports: [ScannerModule, DiskUsageModule, DomainEventsModule],
  controllers: [ProjectsController],
  providers: [
    ProjectsService,
    { provide: PROJECT_FS, useFactory: createProjectFs },
    {
      provide: PROJECT_REGISTRY,
      useFactory: createProjectRegistry,
      inject: [{ token: RuntimeConfigService, optional: true }],
    },
    { provide: PROJECT_ANALYZER, useValue: analyzeProject },
    {
      provide: PROJECT_RUNTIME,
      useFactory: createProjectsRuntime,
      inject: [
        PROJECT_FS,
        PROJECT_REGISTRY,
        PROJECT_ANALYZER,
        ScannerService,
        MutationGateService,
        DiskUsageService,
        PathGuardService,
        ConfigService,
        { token: RuntimeConfigService, optional: true },
      ],
    },
  ],
  exports: [ProjectsService],
})
export class ProjectsModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(noStoreMiddleware)
      .forRoutes({ path: 'projects', method: RequestMethod.GET });
  }
}
