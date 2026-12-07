import { Inject, Module, RequestMethod } from '@nestjs/common';
import type {
  MiddlewareConsumer,
  NestModule,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { win32 } from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import {
  AppException,
  NotFoundException,
} from '@/common/exceptions/app.exception';
import { AppPathsModule } from '@/core/app-paths/app-paths.module';
import { AppPathsService } from '@/core/app-paths/app-paths.service';
import { AuditLogModule } from '@/core/audit-log/audit-log.module';
import { AuditLogService } from '@/core/audit-log/audit-log.service';
import { MutationGateModule } from '@/core/mutation-gate/mutation-gate.module';
import { MutationGateService } from '@/core/mutation-gate/mutation-gate.service';
import { RuntimeConfigService } from '@/core/runtime-config/runtime-config.service';
import { DiskUsageModule } from '@/disk-usage/disk-usage.module';
import { DiskUsageService } from '@/disk-usage/disk-usage.service';
import { FileOpsModule } from '@/file-ops/file-ops.module';
import { FileOpsService } from '@/file-ops/file-ops.service';
import { ProjectsModule } from '@/projects/projects.module';
import { ProjectsService } from '@/projects/projects.service';
import { ScannerModule } from '@/scanner/scanner.module';
import { ScannerService } from '@/scanner/scanner.service';
import { PlatformModule } from '@/platform/platform.module';
import { PROCESS_SNAPSHOT } from '@/platform/interfaces/process-snapshot.interface';
import type { IProcessSnapshot } from '@/platform/interfaces/process-snapshot.interface';
import { createWindowsRunnerProcess } from '@/platform/windows/windows-runner-process';
import type { IWindowsRunnerProcess } from '@/platform/windows/windows-runner-process';
import type { GlobalManager } from '@/global-packages/interfaces/global-packages.types';
import type {
  GlobalProbeSpawn,
  IGlobalServiceRuntime,
  IGlobalTool,
} from '@/global-packages/interfaces/global-packages.runtime';
import {
  GLOBAL_PACKAGES_FS,
  GLOBAL_PACKAGES_PROCESS,
  GLOBAL_PACKAGES_RUNTIME,
} from '@/global-packages/interfaces/global-packages.runtime';
import type { IGlobalDirectoryAccess } from '@/global-packages/discovery/global-location';
import {
  createGlobalProbeSpawn,
  GLOBAL_CWD_TEMP_PREFIX,
  resolveGlobalProbeCwd,
} from '@/global-packages/discovery/global-location';
import {
  removeOwnGlobalCwd,
  sweepStaleGlobalCwds,
} from '@/global-packages/discovery/global-cwd-cleanup';
import { createRunnerFs } from '@/npm-runner/toolchain/runner-input';
import {
  resolveRunnerTool,
  runnerFailure,
} from '@/npm-runner/toolchain/runner-tool';
import { resolveYarnGlobalTool } from '@/global-packages/execution/yarn-global-command';
import {
  assertGlobalLauncher,
  isGlobalAbsolutePath,
  isPnpmGlobalVersion,
} from '@/global-packages/execution/global-command';
import { launchRun } from '@/npm-runner/execution/runner-process';
import type { IRunProcess } from '@/npm-runner/execution/runner-process';
import { GlobalPackagesController } from '@/global-packages/global-packages.controller';
import { GlobalPackagesService } from '@/global-packages/global-packages.service';

export interface IGlobalRuntimeBindings {
  fs: IGlobalServiceRuntime['fs'];
  processes: IWindowsRunnerProcess | null;
  scanner: {
    getLatest(): { projects: readonly { path: string }[] } | null;
  };
  paths: IGlobalServiceRuntime['paths'];
  gate: IGlobalServiceRuntime['gate'];
  audit: IGlobalServiceRuntime['audit'];
  hasActiveReaders?: () => boolean;
  config: Pick<ConfigService, 'get'>;
  runtimeConfig?: Pick<RuntimeConfigService, 'getNpmCommandTimeoutMs'>;
  host?: {
    platform: NodeJS.Platform;
    execPath: string;
    env: Readonly<NodeJS.ProcessEnv>;
    nodeVersion?: string;
  };
  fetcher?: typeof fetch;
  launchProcess?: typeof launchRun;
}

export function createGlobalPackagesRuntime(
  bindings: IGlobalRuntimeBindings,
): IGlobalServiceRuntime {
  const { fs, scanner, gate, audit, config, runtimeConfig } = bindings;
  const host = bindings.host ?? {
    platform: process.platform,
    execPath: process.execPath,
    env: process.env,
    nodeVersion: process.versions.node,
  };
  const environment = Object.freeze({ ...host.env });
  const processes = host.platform === 'win32' ? bindings.processes : null;
  const paths = { ...bindings.paths };
  const getTimeoutMs = () => {
    if (runtimeConfig) return runtimeConfig.getNpmCommandTimeoutMs();
    const timeout = config.get<unknown>('NPM_COMMAND_TIMEOUT_MS');
    return typeof timeout === 'number' ? timeout : undefined;
  };
  const launchProcess = bindings.launchProcess ?? launchRun;
  const tools = new Map<string, IGlobalTool>();
  const retainedProbes = new Set<IRunProcess>();
  let unknownLaunch = false;
  let verification: Promise<boolean> | null = null;
  const key = (path: string) => win32.resolve(path).toLowerCase();
  const clock = {
    now: Date.now,
    setTimeout: (callback: () => void, milliseconds: number) =>
      setTimeout(callback, milliseconds),
    clearTimeout: (handle: unknown) =>
      clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  const unavailable = (reason?: string): AppException =>
    new AppException(
      503,
      'Global packages process adapter unavailable',
      'SERVICE_UNAVAILABLE',
      reason ? { reason } : undefined,
    );
  const requireWindows = () => {
    if (!processes) throw unavailable();
    return processes;
  };
  const scannedProjectPaths = (): readonly string[] => {
    try {
      return scanner.getLatest()?.projects.map((project) => project.path) ?? [];
    } catch (error) {
      if (error instanceof NotFoundException) return [];
      throw error;
    }
  };
  const resolveTool = async (manager: GlobalManager, signal: AbortSignal) => {
    requireWindows();
    signal.throwIfAborted();
    const snapshot = {
      platform: 'win32' as const,
      execPath: host.execPath,
      env: environment,
      signal,
      projectPaths: scannedProjectPaths(),
    };
    const tool: IGlobalTool =
      manager === 'yarn'
        ? await resolveYarnGlobalTool(snapshot, fs)
        : await resolveRunnerTool(manager, snapshot, fs);
    signal.throwIfAborted();
    // Registration, discovery and command construction share the same version and launcher gates.
    if (manager === 'pnpm' && !isPnpmGlobalVersion(tool.version))
      throw runnerFailure('TOOL_VERSION_MISMATCH');
    assertGlobalLauncher(manager, tool);
    tools.set(key(tool.entry ?? tool.file), tool);
    return tool;
  };
  const probe: GlobalProbeSpawn = async (file, args, options) => {
    const adapter = requireWindows();
    options.signal.throwIfAborted();
    const entry = args[0];
    const nativePnpm = /[\\/]pnpm\.exe$/i.test(file);
    const manager = nativePnpm
      ? 'pnpm'
      : entry && /[\\/]npm-cli\.js$/i.test(entry)
        ? 'npm'
        : entry && /[\\/]pnpm\.(?:mjs|cjs|js)$/i.test(entry)
          ? 'pnpm'
          : entry && /[\\/](?:yarn|cli)\.(?:cjs|mjs|js)$/i.test(entry)
            ? 'yarn'
            : null;
    if (
      !manager ||
      !isGlobalAbsolutePath(file) ||
      !Number.isFinite(options.timeout) ||
      options.timeout <= 0 ||
      !Number.isSafeInteger(options.maxBuffer.stdout) ||
      options.maxBuffer.stdout < 0 ||
      !Number.isSafeInteger(options.maxBuffer.stderr) ||
      options.maxBuffer.stderr < 0
    )
      throw unavailable('TOOL_LAYOUT_UNSUPPORTED');
    const tool = await resolveTool(manager, options.signal);
    if (
      key(tool.file) !== key(file) ||
      (nativePnpm
        ? tool.entry !== null
        : !tool.entry || !entry || key(tool.entry) !== key(entry))
    )
      throw unavailable('TOOL_LAYOUT_UNSUPPORTED');
    let retained: IRunProcess | null = null;
    const spawn = createGlobalProbeSpawn(
      tool,
      { processes: adapter, clock },
      {
        launch: launchProcess,
        retain: (child) => {
          retained = child;
          retainedProbes.add(child);
        },
        launchFailed: () => {
          // No handle means no identity-based proof is possible.
          unknownLaunch = true;
        },
      },
    );
    const result = await spawn(file, args, options);
    if (result.terminationVerified && retained) retainedProbes.delete(retained);
    return result;
  };
  const verifyProbeTermination = (): Promise<boolean> => {
    if (verification) return verification;
    const work = async () => {
      for (const child of retainedProbes) {
        try {
          if ((await child.stop()) === 'verified') retainedProbes.delete(child);
        } catch {
          // The retained handle remains available for the next explicit cleanup attempt.
        }
      }
      return !unknownLaunch && retainedProbes.size === 0;
    };
    verification = work().finally(() => {
      verification = null;
    });
    return verification;
  };
  return {
    fs,
    nodeVersion: host.nodeVersion ?? process.versions.node,
    platform: host.platform,
    execPath: host.execPath,
    environment,
    paths,
    scannedProjectPaths,
    resolveTool,
    makeDirectory: async (path) => {
      await mkdir(path, { recursive: true });
    },
    probe,
    fetcher: bindings.fetcher ?? fetch,
    launch: (command, callbacks) => {
      const adapter = requireWindows();
      callbacks.signal.throwIfAborted();
      const nativeCandidate = isGlobalAbsolutePath(command.file)
        ? tools.get(key(command.file))
        : undefined;
      const tool =
        nativeCandidate &&
        nativeCandidate.entry === null &&
        key(nativeCandidate.file) === key(command.file)
          ? nativeCandidate
          : (() => {
              const entryArg = command.args[0];
              if (!entryArg) return undefined;
              const registered = tools.get(key(entryArg));
              return registered &&
                registered.entry !== null &&
                key(registered.file) === key(command.file)
                ? registered
                : undefined;
            })();
      if (!tool) throw unavailable('TOOL_LAYOUT_UNSUPPORTED');
      return launchProcess(
        {
          file: command.file,
          args: [...command.args],
          cwd: command.cwd,
          manager: tool.manager,
          version: tool.version,
        },
        command.env,
        callbacks,
        { processes: adapter, clock },
      );
    },
    verifyProbeTermination,
    get timeoutMs() {
      return getTimeoutMs();
    },
    gate: {
      tryEnter: () => gate.tryEnter(),
      leave: (token) => gate.leave(token),
    },
    audit: { append: (record) => audit.append(record) },
    ...(bindings.hasActiveReaders
      ? { hasActiveReaders: bindings.hasActiveReaders }
      : {}),
    now: () => new Date(),
    monotonicNow: () => performance.now(),
    uuid: randomUUID,
    setTimer: (callback, milliseconds) => setTimeout(callback, milliseconds),
    clearTimer: (handle) => clock.clearTimeout(handle),
  };
}

@Module({
  imports: [
    ScannerModule,
    DiskUsageModule,
    FileOpsModule,
    ProjectsModule,
    PlatformModule,
    MutationGateModule,
    AppPathsModule,
    AuditLogModule,
  ],
  controllers: [GlobalPackagesController],
  providers: [
    GlobalPackagesService,
    {
      provide: GLOBAL_PACKAGES_FS,
      useFactory: (): IGlobalServiceRuntime['fs'] & IGlobalDirectoryAccess => ({
        ...createRunnerFs(),
        readdir: (path) => readdir(path),
        rm: (path, options) => rm(path, options),
      }),
    },
    {
      provide: GLOBAL_PACKAGES_PROCESS,
      inject: [PROCESS_SNAPSHOT],
      useFactory: (snapshot: IProcessSnapshot): IWindowsRunnerProcess | null =>
        process.platform === 'win32'
          ? createWindowsRunnerProcess({
              snapshot,
              systemRoot: process.env.SystemRoot,
              now: Date.now,
              sleep: (milliseconds) =>
                new Promise((resolve) => setTimeout(resolve, milliseconds)),
            })
          : null,
    },
    {
      provide: GLOBAL_PACKAGES_RUNTIME,
      inject: [
        GLOBAL_PACKAGES_FS,
        GLOBAL_PACKAGES_PROCESS,
        ScannerService,
        DiskUsageService,
        FileOpsService,
        ProjectsService,
        AppPathsService,
        MutationGateService,
        AuditLogService,
        ConfigService,
        { token: RuntimeConfigService, optional: true },
      ],
      useFactory: (
        fs: IGlobalServiceRuntime['fs'],
        processes: IWindowsRunnerProcess | null,
        scanner: ScannerService,
        diskUsage: DiskUsageService,
        fileOps: FileOpsService,
        projects: ProjectsService,
        appPaths: AppPathsService,
        gate: MutationGateService,
        audit: AuditLogService,
        config: ConfigService,
        runtimeConfig?: RuntimeConfigService,
      ): IGlobalServiceRuntime => {
        const install = appPaths.appInstallDir;
        const parent = win32.dirname(install);
        const sourceCheckoutDir =
          'sourceCheckoutDir' in appPaths
            ? (appPaths.sourceCheckoutDir ?? null)
            : win32.basename(install).toLowerCase() === 'api' &&
                win32.basename(parent).toLowerCase() === 'apps'
              ? win32.dirname(parent)
              : null;
        const appRootDir =
          'appRootDir' in appPaths && typeof appPaths.appRootDir === 'string'
            ? appPaths.appRootDir
            : (sourceCheckoutDir ?? install);
        const portableBaseDir =
          'portableBaseDir' in appPaths &&
          typeof appPaths.portableBaseDir === 'string'
            ? appPaths.portableBaseDir
            : null;
        return createGlobalPackagesRuntime({
          fs,
          processes,
          scanner,
          gate,
          audit,
          hasActiveReaders: () =>
            scanner.hasRunningScan() ||
            diskUsage.hasRunningMeasurement() ||
            fileOps.hasRunningPreview() ||
            projects.hasRunningAnalysis(),
          config,
          runtimeConfig,
          paths: {
            cacheDir: appPaths.cacheDir,
            appInstallDir: install,
            sourceCheckoutDir,
            appRootDir,
            portableBaseDir,
            dataDir: appPaths.dataDir,
          },
        });
      },
    },
  ],
})
export class GlobalPackagesModule
  implements NestModule, OnModuleInit, OnModuleDestroy
{
  constructor(
    @Inject(GLOBAL_PACKAGES_RUNTIME)
    private readonly runtime: IGlobalServiceRuntime,
  ) {}

  private ownCwd(): string | null {
    if (this.runtime.platform !== 'win32') return null;
    try {
      const cwd = resolveGlobalProbeCwd(this.runtime);
      return win32.basename(cwd).startsWith(GLOBAL_CWD_TEMP_PREFIX)
        ? cwd
        : null;
    } catch {
      return null;
    }
  }

  async onModuleInit(): Promise<void> {
    const cwd = this.ownCwd();
    if (cwd) await sweepStaleGlobalCwds(win32.dirname(cwd), process.pid);
  }

  async onModuleDestroy(): Promise<void> {
    const cwd = this.ownCwd();
    if (cwd) await removeOwnGlobalCwd(cwd);
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply((_request: Request, response: Response, next: NextFunction) => {
        response.setHeader('Cache-Control', 'no-store');
        next();
      })
      .forRoutes({
        path: 'global-packages{/*path}',
        method: RequestMethod.ALL,
      });
  }
}
