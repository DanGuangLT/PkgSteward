import { Module } from '@nestjs/common';
import { DomainEventsModule } from '@/core/events/domain-events.module';
import { DiskFsModule } from '@/core/fs/disk-fs.module';
import { createFileOpsFs } from '@/file-ops/deletion/file-ops-fs';
import { FileOpsController } from '@/file-ops/file-ops.controller';
import { FileOpsService } from '@/file-ops/file-ops.service';
import { GitProbe } from '@/file-ops/git/git-probe';
import { FILE_OPS_FS, GIT_PROBE } from '@/file-ops/interfaces/file-ops.types';
import { ScannerModule } from '@/scanner/scanner.module';

@Module({
  imports: [DiskFsModule, DomainEventsModule, ScannerModule],
  controllers: [FileOpsController],
  providers: [
    FileOpsService,
    { provide: GIT_PROBE, useClass: GitProbe },
    { provide: FILE_OPS_FS, useFactory: createFileOpsFs },
  ],
  exports: [FileOpsService],
})
export class FileOpsModule {}
