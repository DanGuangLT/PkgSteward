import { Module } from '@nestjs/common';
import { NodeRuntimeController } from '@/node-runtime/node-runtime.controller';
import {
  NODE_RUNTIME_DIR_CHECKER,
  NODE_RUNTIME_PROJECT_READER,
  NodeRuntimeService,
} from '@/node-runtime/node-runtime.service';
import {
  defaultProbeExecRunner,
  NODE_MANAGER_PROBE_RUNNER,
} from '@/node-runtime/probes/node-manager.probe';
import {
  defaultDirectoryChecker,
  readProjectNodeConfig,
} from '@/node-runtime/probes/project-node-reader';
import { ScannerModule } from '@/scanner/scanner.module';

@Module({
  imports: [ScannerModule],
  controllers: [NodeRuntimeController],
  providers: [
    NodeRuntimeService,
    { provide: NODE_MANAGER_PROBE_RUNNER, useValue: defaultProbeExecRunner },
    { provide: NODE_RUNTIME_PROJECT_READER, useValue: readProjectNodeConfig },
    { provide: NODE_RUNTIME_DIR_CHECKER, useValue: defaultDirectoryChecker },
  ],
  exports: [NodeRuntimeService],
})
export class NodeRuntimeModule {}
