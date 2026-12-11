import { open } from 'node:fs/promises';
import { createProjectFs } from '@/core/toolchain/project-fs';
import type {
  IRunnerFileHandle,
  IRunnerFs,
} from '@/core/toolchain/toolchain.types';

export const createRunnerFs = (): IRunnerFs => ({
  ...createProjectFs(),
  async open(file: string): Promise<IRunnerFileHandle> {
    const handle = await open(file, 'r');
    return {
      stat: () => handle.stat(),
      close: () => handle.close(),
      async *readChunks(signal: AbortSignal) {
        let position = 0;
        while (true) {
          signal.throwIfAborted();
          const buffer = Buffer.alloc(64 * 1024);
          const { bytesRead } = await handle.read(
            buffer,
            0,
            buffer.length,
            position,
          );
          signal.throwIfAborted();
          if (!bytesRead) return;
          position += bytesRead;
          yield buffer.subarray(0, bytesRead);
        }
      },
    };
  },
});
