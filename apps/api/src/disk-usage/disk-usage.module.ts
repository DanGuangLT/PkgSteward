import { Module } from '@nestjs/common';
import { lstat } from 'node:fs/promises';
import { DiskFsModule } from '@/core/fs/disk-fs.module';
import { DomainEventsModule } from '@/core/events/domain-events.module';
import { DiskUsageCache } from '@/disk-usage/cache/disk-usage-cache';
import { DiskUsageController } from '@/disk-usage/disk-usage.controller';
import {
  DISK_MARKER_FS,
  DiskUsageService,
} from '@/disk-usage/disk-usage.service';
import {
  DISK_WALKER,
  walkDiskUsage,
} from '@/disk-usage/traversal/disk-usage-walker';

@Module({
  imports: [DiskFsModule, DomainEventsModule],
  controllers: [DiskUsageController],
  providers: [
    DiskUsageService,
    DiskUsageCache,
    { provide: DISK_WALKER, useValue: walkDiskUsage },
    {
      provide: DISK_MARKER_FS,
      useValue: { lstat: (path: string) => lstat(path, { bigint: true }) },
    },
  ],
  exports: [DiskUsageService],
})
export class DiskUsageModule {}
