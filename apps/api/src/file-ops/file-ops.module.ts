import { Module } from '@nestjs/common';
import { DiskFsModule } from '@/core/fs/disk-fs.module';
import { DiskUsageModule } from '@/disk-usage/disk-usage.module';
import { createFileOpsFs } from '@/file-ops/deletion/file-ops-fs';
import { FileOpsController } from '@/file-ops/file-ops.controller';
import { FileOpsService } from '@/file-ops/file-ops.service';
import { GitProbe } from '@/file-ops/git/git-probe';
import { FILE_OPS_FS } from '@/file-ops/interfaces/file-ops.types';
import { ProjectsModule } from '@/projects/projects.module';
import { ScannerModule } from '@/scanner/scanner.module';

@Module({
  imports: [DiskFsModule, ScannerModule, DiskUsageModule, ProjectsModule],
  controllers: [FileOpsController],
  providers: [
    FileOpsService,
    GitProbe,
    { provide: FILE_OPS_FS, useFactory: createFileOpsFs },
  ],
  exports: [FileOpsService],
})
export class FileOpsModule {}
