import { Global, Module } from '@nestjs/common';
import { createDiskFs, DISK_FS } from '@/core/fs/disk-fs';

@Global()
@Module({
  providers: [{ provide: DISK_FS, useFactory: createDiskFs }],
  exports: [DISK_FS],
})
export class DiskFsModule {}
