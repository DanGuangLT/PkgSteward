import type { BigIntStats, Dirent } from 'node:fs';
import { lstat, opendir, realpath } from 'node:fs/promises';

export const DISK_CONCURRENCY = 8;
export const DISK_FS = Symbol('DISK_FS');

export interface IDiskFs {
  entries(path: string, signal: AbortSignal): AsyncIterable<Dirent>;
  lstat(path: string, signal?: AbortSignal): Promise<BigIntStats>;
  realpath(path: string, signal?: AbortSignal): Promise<string>;
}

let metadataActive = 0;
const metadataWaiters: (() => void)[] = [];

const withMetadataPermit = async <T>(
  operation: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> => {
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      const index = metadataWaiters.indexOf(start);
      if (index >= 0) metadataWaiters.splice(index, 1);
      reject(new Error('Disk metadata operation cancelled'));
    };
    const start = () => {
      signal?.removeEventListener('abort', onAbort);
      metadataActive++;
      resolve();
    };
    if (signal?.aborted) {
      reject(new Error('Disk metadata operation cancelled'));
    } else if (metadataActive < DISK_CONCURRENCY) {
      start();
    } else {
      metadataWaiters.push(start);
      signal?.addEventListener('abort', onAbort, { once: true });
    }
  });
  try {
    if (signal?.aborted) throw new Error('Disk metadata operation cancelled');
    return await operation();
  } finally {
    // Huỷ job không trả permit sớm: syscall phải thật sự settle trước.
    metadataActive--;
    metadataWaiters.shift()?.();
  }
};

export const createDiskFs = (): IDiskFs => ({
  lstat: (path, signal) =>
    withMetadataPermit(() => lstat(path, { bigint: true }), signal),
  realpath: (path, signal) => withMetadataPermit(() => realpath(path), signal),
  async *entries(path, signal) {
    if (signal.aborted) return;
    let directory: Awaited<ReturnType<typeof opendir>> | undefined;
    try {
      directory = await withMetadataPermit(() => opendir(path), signal);
      if (signal.aborted) return;
      const handle = directory;
      while (!signal.aborted) {
        const entry = await withMetadataPermit(() => handle.read(), signal);
        if (signal.aborted || !entry) return;
        yield entry;
      }
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      if (directory) {
        const handle = directory;
        await withMetadataPermit(() => handle.close());
      }
    }
  },
});
