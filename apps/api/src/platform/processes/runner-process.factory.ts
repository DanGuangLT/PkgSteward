import type { IProcessSnapshot } from '@/platform/interfaces/process-snapshot.interface';
import type { IWindowsRunnerProcess } from '@/platform/interfaces/runner-process.interface';
import { createWindowsRunnerProcess } from '@/platform/windows/windows-runner-process';

export const createRunnerProcess = (
  platform: NodeJS.Platform,
  snapshot: IProcessSnapshot,
): IWindowsRunnerProcess | null =>
  platform === 'win32'
    ? createWindowsRunnerProcess({
        snapshot,
        systemRoot: process.env.SystemRoot,
        now: Date.now,
        sleep: (milliseconds) =>
          new Promise((resolve) => setTimeout(resolve, milliseconds)),
      })
    : null;
