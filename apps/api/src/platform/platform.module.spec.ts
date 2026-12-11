jest.mock('execa', () => ({ execa: jest.fn() }));
jest.mock('@/platform/drives/drive-detector.factory', () => ({
  createDriveDetector: jest.fn(),
}));
jest.mock('@/platform/recycle/recycle-bin.factory', () => ({
  createRecycleBin: jest.fn(),
}));
jest.mock('@/platform/processes/process-snapshot.factory', () => ({
  createProcessSnapshot: jest.fn(),
}));
jest.mock('@/platform/processes/runner-process.factory', () => ({
  createRunnerProcess: jest.fn(),
}));

import { Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createDriveDetector } from '@/platform/drives/drive-detector.factory';
import { createRecycleBin } from '@/platform/recycle/recycle-bin.factory';
import { createProcessSnapshot } from '@/platform/processes/process-snapshot.factory';
import { createRunnerProcess } from '@/platform/processes/runner-process.factory';
import { DRIVE_DETECTOR } from '@/platform/interfaces/drive-detector.interface';
import { RECYCLE_BIN } from '@/platform/interfaces/recycle-bin.interface';
import { PROCESS_SNAPSHOT } from '@/platform/interfaces/process-snapshot.interface';
import { WINDOWS_RUNNER_PROCESS } from '@/platform/interfaces/runner-process.interface';
import { WINDOWS_NATIVE_CONSOLE_FACTORY } from '@/platform/interfaces/native-console.interface';
import { createWindowsNativeConsole } from '@/platform/windows/windows-native-console';
import { PlatformModule } from '@/platform/platform.module';

const CONSUMER = Symbol('PLATFORM_CONSUMER');
@Module({
  imports: [PlatformModule],
  providers: [
    {
      provide: CONSUMER,
      inject: [
        DRIVE_DETECTOR,
        RECYCLE_BIN,
        PROCESS_SNAPSHOT,
        WINDOWS_RUNNER_PROCESS,
        WINDOWS_NATIVE_CONSOLE_FACTORY,
      ],
      useFactory: (
        drives: unknown,
        recycle: unknown,
        processes: unknown,
        runnerProcess: unknown,
        nativeConsoleFactory: unknown,
      ) => ({
        drives,
        recycle,
        processes,
        runnerProcess,
        nativeConsoleFactory,
      }),
    },
  ],
})
class ConsumerModule {}

describe('PlatformModule', () => {
  it('exports all five adapters/factories and selects each using the host platform', async () => {
    const drives = { listFixedDrives: jest.fn() };
    const recycle = { recycle: jest.fn() };
    const processes = { capture: jest.fn() };
    const runnerProcess = { capture: jest.fn() };
    jest.mocked(createDriveDetector).mockReturnValue(drives);
    jest.mocked(createRecycleBin).mockReturnValue(recycle);
    jest.mocked(createProcessSnapshot).mockReturnValue(processes);
    jest.mocked(createRunnerProcess).mockReturnValue(runnerProcess as never);
    const module = await Test.createTestingModule({
      imports: [ConsumerModule],
    }).compile();
    try {
      expect(module.get<unknown>(CONSUMER)).toEqual({
        drives,
        recycle,
        processes,
        runnerProcess,
        nativeConsoleFactory: createWindowsNativeConsole,
      });
      expect(createDriveDetector).toHaveBeenCalledWith(process.platform);
      expect(createRecycleBin).toHaveBeenCalledWith(process.platform);
      expect(createProcessSnapshot).toHaveBeenCalledWith(process.platform);
      expect(createRunnerProcess).toHaveBeenCalledWith(
        process.platform,
        processes,
      );
    } finally {
      await module.close();
    }
  });
});
