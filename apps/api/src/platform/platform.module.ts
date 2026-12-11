import { Global, Module } from '@nestjs/common';
import { createDriveDetector } from '@/platform/drives/drive-detector.factory';
import { DRIVE_DETECTOR } from '@/platform/interfaces/drive-detector.interface';
import { RECYCLE_BIN } from '@/platform/interfaces/recycle-bin.interface';
import {
  PROCESS_SNAPSHOT,
  type IProcessSnapshot,
} from '@/platform/interfaces/process-snapshot.interface';
import { WINDOWS_RUNNER_PROCESS } from '@/platform/interfaces/runner-process.interface';
import { WINDOWS_NATIVE_CONSOLE_FACTORY } from '@/platform/interfaces/native-console.interface';
import { createRecycleBin } from '@/platform/recycle/recycle-bin.factory';
import { createProcessSnapshot } from '@/platform/processes/process-snapshot.factory';
import { createRunnerProcess } from '@/platform/processes/runner-process.factory';
import { createWindowsNativeConsole } from '@/platform/windows/windows-native-console';

@Global()
@Module({
  providers: [
    {
      provide: DRIVE_DETECTOR,
      useFactory: () => createDriveDetector(process.platform),
    },
    {
      provide: RECYCLE_BIN,
      useFactory: () => createRecycleBin(process.platform),
    },
    {
      provide: PROCESS_SNAPSHOT,
      useFactory: () => createProcessSnapshot(process.platform),
    },
    {
      provide: WINDOWS_RUNNER_PROCESS,
      inject: [PROCESS_SNAPSHOT],
      useFactory: (snapshot: IProcessSnapshot) =>
        createRunnerProcess(process.platform, snapshot),
    },
    {
      provide: WINDOWS_NATIVE_CONSOLE_FACTORY,
      useValue: createWindowsNativeConsole,
    },
  ],
  exports: [
    DRIVE_DETECTOR,
    RECYCLE_BIN,
    PROCESS_SNAPSHOT,
    WINDOWS_RUNNER_PROCESS,
    WINDOWS_NATIVE_CONSOLE_FACTORY,
  ],
})
export class PlatformModule {}
