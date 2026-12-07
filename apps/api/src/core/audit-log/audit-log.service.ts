import {
  Inject,
  Injectable,
  Optional,
  type OnModuleDestroy,
} from '@nestjs/common';
import { open, rename, rm, stat } from 'fs/promises';
import { AppPathsService } from '@/core/app-paths/app-paths.service';
import type {
  IAuditLogService,
  IAuditRecord,
} from '@/core/audit-log/interfaces/audit-log.types';

export const AUDIT_LOG_MAX_BYTES = 10 * 1024 * 1024;
export const AUDIT_LOG_MAX_ARCHIVES = 5;
export const AUDIT_LOG_OPTIONS = Symbol('AUDIT_LOG_OPTIONS');

export interface IAuditLogOptions {
  maxBytes?: number;
  maxArchives?: number;
}

@Injectable()
export class AuditLogService implements IAuditLogService, OnModuleDestroy {
  private pending: Promise<void> = Promise.resolve();
  private readonly maxBytes: number;
  private readonly maxArchives: number;

  constructor(
    private readonly appPaths: AppPathsService,
    @Optional()
    @Inject(AUDIT_LOG_OPTIONS)
    options?: IAuditLogOptions,
  ) {
    this.maxBytes = options?.maxBytes ?? AUDIT_LOG_MAX_BYTES;
    this.maxArchives = options?.maxArchives ?? AUDIT_LOG_MAX_ARCHIVES;
  }

  async onModuleDestroy(): Promise<void> {
    await this.pending.catch(() => undefined);
  }

  private archivePath(index: number): string {
    const base = this.appPaths.auditLogFilePath;
    if (base.endsWith('.jsonl')) {
      return `${base.slice(0, -'.jsonl'.length)}.${index}.jsonl`;
    }
    return `${base}.${index}`;
  }

  private async rotateIfNeeded(): Promise<void> {
    let fileStat: Awaited<ReturnType<typeof stat>>;
    try {
      fileStat = await stat(this.appPaths.auditLogFilePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    if (!fileStat.isFile() || fileStat.size < this.maxBytes) return;

    await rm(this.archivePath(this.maxArchives), { force: true });
    for (let i = this.maxArchives - 1; i >= 1; i -= 1) {
      try {
        await rename(this.archivePath(i), this.archivePath(i + 1));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    try {
      await rename(this.appPaths.auditLogFilePath, this.archivePath(1));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  append(record: IAuditRecord): Promise<void> {
    const write = this.pending.then(async () => {
      const line =
        JSON.stringify({ time: new Date().toISOString(), ...record }) + '\n';
      await this.appPaths.ensureDir('logs');
      await this.rotateIfNeeded();
      const fh = await open(this.appPaths.auditLogFilePath, 'a', 0o600);
      try {
        await fh.writeFile(line, 'utf8');
        if (record.phase === 'intent') {
          await fh.sync();
        }
      } finally {
        await fh.close();
      }
    });

    // Recover only the queue tail; the caller keeps the original rejection.
    this.pending = write.catch(() => undefined);
    return write;
  }
}
