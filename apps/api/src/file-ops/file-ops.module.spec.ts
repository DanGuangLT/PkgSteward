import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { Global, Module } from '@nestjs/common';
import { AppPathsService } from '@/core/app-paths/app-paths.service';
import { AuditLogService } from '@/core/audit-log/audit-log.service';
import { DomainEventsModule } from '@/core/events/domain-events.module';
import { MutationGateService } from '@/core/mutation-gate/mutation-gate.service';
import { PathGuardService } from '@/core/path-guard/path-guard.service';
import { DiskUsageModule } from '@/disk-usage/disk-usage.module';
import { DiskUsageService } from '@/disk-usage/disk-usage.service';
import { FileOpsModule } from '@/file-ops/file-ops.module';
import { FileOpsService } from '@/file-ops/file-ops.service';
import { DRIVE_DETECTOR } from '@/platform/interfaces/drive-detector.interface';
import { PROCESS_SNAPSHOT } from '@/platform/interfaces/process-snapshot.interface';
import { RECYCLE_BIN } from '@/platform/interfaces/recycle-bin.interface';
import { ProjectsModule } from '@/projects/projects.module';
import { ProjectsService } from '@/projects/projects.service';
import { ScannerCache } from '@/scanner/cache/scanner-cache';

@Global()
@Module({
  providers: [
    {
      provide: ConfigService,
      useValue: new ConfigService({
        SCAN_ROOT_PATHS: 'D:\\TEST-root',
        MAX_SCAN_DEPTH: 0,
      }),
    },
    {
      provide: AppPathsService,
      useValue: { cacheDir: 'D:\\TEST-cache', dataDir: 'D:\\TEST-data' },
    },
    {
      provide: DRIVE_DETECTOR,
      useValue: { listFixedDrives: jest.fn(() => Promise.resolve([])) },
    },
    { provide: PathGuardService, useValue: {} },
    { provide: MutationGateService, useValue: new MutationGateService() },
    { provide: AuditLogService, useValue: { append: jest.fn() } },
    {
      provide: PROCESS_SNAPSHOT,
      useValue: {
        capture: jest.fn(() =>
          Promise.resolve({ status: 'ok', processes: [] }),
        ),
      },
    },
    { provide: RECYCLE_BIN, useValue: { recycle: jest.fn() } },
  ],
  exports: [
    ConfigService,
    AppPathsService,
    DRIVE_DETECTOR,
    PathGuardService,
    MutationGateService,
    AuditLogService,
    PROCESS_SNAPSHOT,
    RECYCLE_BIN,
  ],
})
class FileOpsTestCoreModule {}

describe('FileOpsModule wiring', () => {
  it('decouples FileOpsModule from DiskUsageModule and ProjectsModule while dispatching domain events', async () => {
    const imports = (Reflect.getMetadata('imports', FileOpsModule) ?? []) as {
      name?: string;
    }[];
    const names = imports.map((entry) => entry.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'DiskFsModule',
        'DomainEventsModule',
        'ScannerModule',
      ]),
    );
    expect(names).not.toContain('DiskUsageModule');
    expect(names).not.toContain('ProjectsModule');

    const moduleRef = await Test.createTestingModule({
      imports: [
        FileOpsTestCoreModule,
        DomainEventsModule,
        DiskUsageModule,
        ProjectsModule,
        FileOpsModule,
      ],
    })
      .overrideProvider(ScannerCache)
      .useValue({
        load: jest.fn(() => Promise.resolve(null)),
        save: jest.fn(() => Promise.resolve()),
        flush: jest.fn(() => Promise.resolve()),
        clear: jest.fn(() => Promise.resolve()),
      })
      .compile();
    try {
      const fileOps = moduleRef.get(FileOpsService);
      const diskUsage = moduleRef.get(DiskUsageService);
      const projects = moduleRef.get(ProjectsService);
      expect(fileOps).toBeInstanceOf(FileOpsService);
      expect(diskUsage).toBeInstanceOf(DiskUsageService);
      expect(projects).toBeInstanceOf(ProjectsService);
    } finally {
      await moduleRef.close();
    }
  });
});
