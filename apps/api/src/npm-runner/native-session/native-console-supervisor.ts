import 'reflect-metadata';
import { execa } from 'execa';
import { win32 } from 'node:path';
import * as fs from 'node:fs/promises';
import type { IRunnerFs } from '@/npm-runner/interfaces/npm-runner.types';
import type {
  INativeSessionIdentity,
  NativeBridgeCommand,
  NativeBridgeFrame,
  NativeCoordinatorCommand,
  NativeSupervisorFrame,
} from '@/npm-runner/native-session/native-protocol';
import {
  NativeCommandSequence,
  parseBridgeToSupervisorFrame,
  parseCoordinatorToSupervisorFrame,
  sanitizeShellEnv,
} from '@/npm-runner/native-session/native-protocol';
import {
  createNamedPipeBridgeServer,
  generatePipeCredentials,
  type INamedPipeBridgeServer,
} from '@/npm-runner/native-session/native-pipe';
import { buildInteractiveShellEnv } from '@/npm-runner/toolchain/runner-environment';
import {
  runnerIdentity,
  sameRunnerIdentity,
} from '@/npm-runner/toolchain/runner-tool';
import { isFullyQualifiedPath, toComparable } from '@/common/utils/path.util';
import { windowsSystemRoot } from '@/platform/windows/windows-process-snapshot';

export const POWERSHELL_BRIDGE_BOOTSTRAP_COMMAND =
  '$p = New-Object System.Diagnostics.Process; $p.StartInfo.FileName = $env:PKGSTEWARD_NODE; $p.StartInfo.Arguments = $env:PKGSTEWARD_BRIDGE_ARG; $p.StartInfo.UseShellExecute = $false; $started = $false; try { $started = $p.Start(); if ($started) { $p.WaitForExit() } } finally { $c = if ($started -and $p.HasExited) { $p.ExitCode } else { 1 }; Remove-Item Env:PKGSTEWARD_* -ErrorAction SilentlyContinue; $p.Dispose(); if ($c -ne 0) { exit $c } }';

export const POWERSHELL_HOST_LAUNCHER_COMMAND =
  "$psi = New-Object System.Diagnostics.ProcessStartInfo; $psi.FileName = $env:PKGSTEWARD_HOST_FILE; $psi.Arguments = $env:PKGSTEWARD_HOST_ARGS; $psi.WorkingDirectory = $env:PKGSTEWARD_HOST_CWD; $psi.UseShellExecute = $false; $psi.CreateNoWindow = $false; $psi.EnvironmentVariables.Remove('PKGSTEWARD_HOST_FILE'); $psi.EnvironmentVariables.Remove('PKGSTEWARD_HOST_ARGS'); $psi.EnvironmentVariables.Remove('PKGSTEWARD_HOST_CWD'); $p = [System.Diagnostics.Process]::Start($psi); if (-not $p) { exit 1 }; [Console]::Out.WriteLine($p.Id); [Console]::Out.Flush(); $p.WaitForExit(); $code = $p.ExitCode; $p.Dispose(); exit $code";

function encodePowerShellCommand(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

export interface INativeExitOutcome {
  exitCode: number | null;
  signal: string | null;
}
export interface INativeParentPort {
  send(frame: NativeSupervisorFrame | NativeBridgeFrame): void;
  onMessage(listener: (raw: unknown) => void): () => void;
  onDisconnect(listener: () => void): () => void;
}
export interface INativeChild {
  readonly pid: number | undefined;
  send(frame: NativeCoordinatorCommand | NativeBridgeCommand): void;
  disconnect(): void;
  onMessage(listener: (raw: unknown) => void): () => void;
  onExit(
    listener: (exitCode: number | null, signal: string | null) => void,
  ): () => void;
  onDisconnect(listener: () => void): () => void;
}
export interface INativeLaunchOptions {
  detached: boolean;
  windowsHide: boolean;
  ipc: true;
  serialization: 'json';
  stdin: 'ignore';
  stdout: 'ignore';
  stderr: 'ignore';
  shell: false;
  extendEnv: false;
  env: NodeJS.ProcessEnv;
}
export type NativeNodeSpawn = (
  file: string,
  args: string[],
  options: INativeLaunchOptions,
) => INativeChild;

/** No unref or automatic execa exit-kill: IPC disconnect owns supervisor cleanup. */
export const spawnNativeNode: NativeNodeSpawn = (file, args, options) => {
  const child = execa(file, args, {
    ...options,
    cleanup: false,
    killDescendants: false,
    preferLocal: false,
    buffer: false,
    reject: false,
    verbose: 'none',
  });
  // Consume spawn errors; the normalized exit listener reports failure once.
  void child.catch(() => undefined);
  const native = child.nodeChildProcess;
  const sendErrors = new Set<() => void>();
  return {
    get pid() {
      return child.pid;
    },
    send(frame) {
      native.send(frame, (error: Error | null) => {
        if (error) for (const listener of sendErrors) listener();
      });
    },
    disconnect() {
      if (native.connected) native.disconnect();
    },
    onMessage(listener) {
      native.on('message', listener);
      return () => {
        native.off('message', listener);
      };
    },
    onDisconnect(listener) {
      native.on('disconnect', listener);
      sendErrors.add(listener);
      return () => {
        native.off('disconnect', listener);
        sendErrors.delete(listener);
      };
    },
    onExit(listener) {
      let sent = false;
      const done = (code: number | null, signal: string | null) => {
        if (!sent) {
          sent = true;
          listener(code, signal);
        }
      };
      const error = () => done(null, null);
      native.on('exit', done);
      native.on('error', error);
      return () => {
        native.off('exit', done);
        native.off('error', error);
      };
    },
  };
};
export function nativeLaunchOptions(
  systemRoot: string,
  detached: boolean,
): INativeLaunchOptions {
  return {
    detached,
    windowsHide: detached,
    ipc: true,
    serialization: 'json',
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
    shell: false,
    extendEnv: false,
    env: { SystemRoot: systemRoot, Path: win32.join(systemRoot, 'System32') },
  };
}
export interface IPowerShellHostChild {
  readonly pid: number | undefined;
  readonly hostPid: Promise<number>;
  onExit(
    listener: (exitCode: number | null, signal: string | null) => void,
  ): () => void;
  kill(): void;
}
export type SpawnPowerShellHost = (
  file: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs?: number },
) => IPowerShellHostChild;

export function spawnPowerShellHost(
  file: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs?: number },
): IPowerShellHostChild {
  const child = execa(file, args, {
    cwd: options.cwd,
    env: options.env,
    detached: true,
    windowsHide: true,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'ignore',
    shell: false,
    extendEnv: false,
    cleanup: false,
    killDescendants: false,
    preferLocal: false,
    buffer: false,
    reject: false,
    verbose: 'none',
  });
  void child.catch(() => undefined);
  const native = child.nodeChildProcess;

  const hostPid = new Promise<number>((resolve, reject) => {
    let settled = false;
    let buf = '';
    const timeoutMs = options.timeoutMs ?? 10_000;
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Timed out waiting for PowerShell host PID'));
    }, timeoutMs);

    const onData = (chunk: string | Buffer) => {
      if (settled) return;
      buf += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      if (Buffer.byteLength(buf, 'utf8') > 64) {
        cleanup();
        reject(new Error('PowerShell host PID output exceeded limit'));
        return;
      }
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      const line = buf.slice(0, nl).trim();
      cleanup();
      if (!/^[1-9]\d{0,9}$/.test(line)) {
        reject(new Error('Invalid PowerShell host PID'));
        return;
      }
      const pid = Number(line);
      if (!Number.isSafeInteger(pid) || pid <= 0) {
        reject(new Error('Unsafe PowerShell host PID'));
        return;
      }
      resolve(pid);
    };
    const onEarlyExit = () => {
      if (settled) return;
      cleanup();
      reject(new Error('PowerShell launcher exited before reporting host PID'));
    };
    const cleanup = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      native.stdout?.off('data', onData);
      native.off('exit', onEarlyExit);
      native.off('error', onEarlyExit);
    };

    if (!native.stdout) {
      cleanup();
      reject(new Error('Missing PowerShell launcher stdout pipe'));
      return;
    }
    native.stdout.setEncoding('utf8');
    native.stdout.on('data', onData);
    native.on('exit', onEarlyExit);
    native.on('error', onEarlyExit);
  });
  void hostPid.catch(() => undefined);

  return {
    get pid() {
      return child.pid;
    },
    hostPid,
    onExit(listener) {
      let sent = false;
      const done = (code: number | null, signal: string | null) => {
        if (!sent) {
          sent = true;
          listener(code, signal);
        }
      };
      const onError = () => done(null, null);
      native.on('exit', done);
      native.on('error', onError);
      return () => {
        native.off('exit', done);
        native.off('error', onError);
      };
    },
    kill() {
      native.kill();
    },
  };
}

export interface INativeSupervisorDeps {
  identity: INativeSessionIdentity;
  execPath: string;
  entryDir: string;
  systemRoot: string | undefined;
  fs: Pick<IRunnerFs, 'lstat' | 'realpath'>;
  parent: INativeParentPort;
  spawn: NativeNodeSpawn;
  taskkill(file: string, args: string[], timeoutMs: number): Promise<void>;
  spawnPowerShellHost?: SpawnPowerShellHost;
  createPipeServer?: typeof createNamedPipeBridgeServer;
  setTimer?: (
    callback: () => void,
    ms: number,
  ) => ReturnType<typeof setTimeout>;
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
}
export function createNativeConsoleSupervisor(deps: INativeSupervisorDeps): {
  settled: Promise<void>;
} {
  const sequence = new NativeCommandSequence(deps.identity);
  const root = windowsSystemRoot(deps.systemRoot);
  const bridgeFile = win32.join(deps.entryDir, 'native-console-entry.js');
  const setTimerFn = deps.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
  const clearTimerFn = deps.clearTimer ?? ((h) => clearTimeout(h));
  const spawnPsHostFn = deps.spawnPowerShellHost ?? spawnPowerShellHost;
  const createPipeServerFn =
    deps.createPipeServer ?? createNamedPipeBridgeServer;

  let child: INativeChild | null = null;
  let childLive = false;
  let disconnectTimer: ReturnType<typeof setTimeout> | undefined;

  let pipeServer: INamedPipeBridgeServer | null = null;
  let psLauncher: IPowerShellHostChild | null = null;
  let launcherLive = false;
  let hostPidValue: number | null = null;
  let openShellGoSent = false;
  let shellHandoffDone = false;
  let pipeDisconnectTimer: ReturnType<typeof setTimeout> | undefined;

  let bridgeSessionEnded = false;
  let stopping = false;
  let finished = false;
  let queue = Promise.resolve();
  let cleanup: Promise<void> | null = null;
  const removers: (() => void)[] = [];
  let resolve!: () => void;
  const settled = new Promise<void>((done) => {
    resolve = done;
  });
  const clearGraceTimers = () => {
    if (disconnectTimer !== undefined) {
      clearTimerFn(disconnectTimer);
      disconnectTimer = undefined;
    }
    if (pipeDisconnectTimer !== undefined) {
      clearTimerFn(pipeDisconnectTimer);
      pipeDisconnectTimer = undefined;
    }
  };
  const send = (frame: NativeSupervisorFrame) => {
    try {
      deps.parent.send(frame);
    } catch {
      stopping = true;
    }
  };
  const finish = () => {
    if (finished) return;
    finished = true;
    clearGraceTimers();
    if (pipeServer) {
      try {
        pipeServer.close();
      } catch {
        /* pipe already closed */
      }
    }
    for (const remove of removers.splice(0)) remove();
    resolve();
  };
  const stopChild = async () => {
    if (pipeServer || psLauncher) {
      if (pipeServer) {
        if (!shellHandoffDone) {
          try {
            pipeServer.send({ ...deps.identity, type: 'stop' });
          } catch {
            /* pipe may not be authenticated yet */
          }
        }
        try {
          pipeServer.close();
        } catch {
          /* pipe already closed */
        }
      }
      if (!root) return;
      const taskkillPath = win32.join(root, 'System32', 'taskkill.exe');
      let firstError: Error | undefined;
      if (hostPidValue !== null) {
        try {
          await deps.taskkill(
            taskkillPath,
            ['/PID', String(hostPidValue), '/T', '/F'],
            10_000,
          );
        } catch (err) {
          firstError ??= err instanceof Error ? err : new Error(String(err));
        }
      }
      if (psLauncher && launcherLive && psLauncher.pid) {
        try {
          await deps.taskkill(
            taskkillPath,
            ['/PID', String(psLauncher.pid), '/T', '/F'],
            10_000,
          );
        } catch (err) {
          firstError ??= err instanceof Error ? err : new Error(String(err));
        }
      }
      if (firstError !== undefined) throw firstError;
      return;
    }
    if (!child || !childLive) return;
    try {
      child.send({ ...deps.identity, type: 'stop' });
    } catch {
      /* taskkill remains required */
    }
    if (!root || !child.pid) return;
    await deps.taskkill(
      win32.join(root, 'System32', 'taskkill.exe'),
      ['/PID', String(child.pid), '/T', '/F'],
      10_000,
    );
  };
  const shutdown = (): Promise<void> => {
    stopping = true;
    cleanup ??= (async () => {
      try {
        await stopChild();
      } catch {
        /* API independently verifies cleanup */
      } finally {
        finish();
      }
    })();
    return cleanup;
  };
  const fail = (code: 'START_FAILED' | 'PROTOCOL_ERROR') => {
    if (finished) return;
    stopping = true;
    send({
      ...deps.identity,
      type: 'supervisor-error',
      code,
      message: 'Native supervisor failed',
    });
    queue = queue.then(shutdown).catch(shutdown);
  };
  const checkFile = async (file: string): Promise<boolean> => {
    const before = runnerIdentity(file, await deps.fs.lstat(file));
    return (
      before.stat.isFile() &&
      !before.stat.isSymbolicLink() &&
      toComparable(await deps.fs.realpath(file), 'win32') ===
        toComparable(file, 'win32') &&
      sameRunnerIdentity(before.stat, await deps.fs.lstat(file))
    );
  };
  const handle = async (frame: NativeCoordinatorCommand) => {
    if (stopping) {
      await shutdown();
      return;
    }
    if (frame.type === 'spawn-bridge') {
      if (
        !root ||
        !isFullyQualifiedPath(deps.execPath, 'win32') ||
        win32.basename(deps.execPath).toLowerCase() !== 'node.exe' ||
        toComparable(frame.execPath, 'win32') !==
          toComparable(deps.execPath, 'win32') ||
        !isFullyQualifiedPath(deps.entryDir, 'win32') ||
        !(await checkFile(deps.execPath)) ||
        !(await checkFile(bridgeFile))
      ) {
        fail('START_FAILED');
        return;
      }
      if (stopping) {
        await shutdown();
        return;
      }
      if (frame.shell === 'powershell') {
        const expectedShellFile = win32.join(
          root,
          'System32',
          'WindowsPowerShell',
          'v1.0',
          'powershell.exe',
        );
        if (
          toComparable(frame.shellFile, 'win32') !==
            toComparable(expectedShellFile, 'win32') ||
          !isFullyQualifiedPath(frame.cwd, 'win32') ||
          bridgeFile.includes('"') ||
          /[\r\n\0]/.test(bridgeFile) ||
          !(await checkFile(frame.shellFile))
        ) {
          fail('START_FAILED');
          return;
        }
        if (stopping) {
          await shutdown();
          return;
        }
        const creds = generatePipeCredentials(deps.identity);
        const server = createPipeServerFn({
          pipePath: creds.pipePath,
          token: creds.token,
          identity: deps.identity,
          setTimer: setTimerFn,
          clearTimer: clearTimerFn,
        });
        pipeServer = server;
        await server.ready;
        if (stopping) {
          await shutdown();
          return;
        }

        const baseShellEnv = sanitizeShellEnv(
          buildInteractiveShellEnv(frame.shellEnv),
        );
        const launcherEnv: NodeJS.ProcessEnv = Object.create(
          null,
        ) as NodeJS.ProcessEnv;
        for (const [k, v] of Object.entries(baseShellEnv)) {
          if (!k.toUpperCase().startsWith('PKGSTEWARD_') && v !== undefined) {
            launcherEnv[k] = v;
          }
        }
        launcherEnv.PKGSTEWARD_HOST_FILE = frame.shellFile;
        launcherEnv.PKGSTEWARD_HOST_ARGS = `-NoProfile -NoExit -EncodedCommand ${encodePowerShellCommand(
          POWERSHELL_BRIDGE_BOOTSTRAP_COMMAND,
        )}`;
        launcherEnv.PKGSTEWARD_HOST_CWD = frame.cwd;
        launcherEnv.PKGSTEWARD_NODE = deps.execPath;
        launcherEnv.PKGSTEWARD_BRIDGE_ARG = `"${bridgeFile}" ${deps.identity.jobId} ${String(deps.identity.generation)}`;
        launcherEnv.PKGSTEWARD_PIPE = creds.pipePath;
        launcherEnv.PKGSTEWARD_TOKEN = creds.token;

        let pendingBridgeAuthPid: number | null = null;
        const pendingBridgeMessages: unknown[] = [];

        const forwardBridgeMessage = (raw: unknown) => {
          if (stopping || finished) return;
          try {
            const payload = parseBridgeToSupervisorFrame(raw, deps.identity);
            if (payload.type === 'shell-handoff') {
              if (
                !openShellGoSent ||
                hostPidValue === null ||
                shellHandoffDone
              ) {
                fail('PROTOCOL_ERROR');
                return;
              }
              shellHandoffDone = true;
              server.close();
              send({
                ...deps.identity,
                type: 'bridge-frame',
                payload: {
                  ...deps.identity,
                  type: 'shell-spawned',
                  pid: hostPidValue,
                },
              });
              return;
            }
            send({
              ...deps.identity,
              type: 'bridge-frame',
              payload,
            });
          } catch {
            fail('PROTOCOL_ERROR');
          }
        };

        removers.push(
          server.onAuthenticated((bridgePid) => {
            if (stopping || finished) return;
            if (hostPidValue === null) {
              pendingBridgeAuthPid = bridgePid;
              return;
            }
            send({
              ...deps.identity,
              type: 'bridge-spawned',
              pid: bridgePid,
            });
          }),
        );
        removers.push(
          server.onMessage((raw) => {
            if (stopping || finished) return;
            if (hostPidValue === null) {
              if (pendingBridgeMessages.length >= 16) {
                fail('PROTOCOL_ERROR');
                return;
              }
              pendingBridgeMessages.push(raw);
              return;
            }
            forwardBridgeMessage(raw);
          }),
        );
        removers.push(
          server.onDisconnect(() => {
            if (
              !shellHandoffDone &&
              launcherLive &&
              !stopping &&
              !bridgeSessionEnded &&
              pipeDisconnectTimer === undefined
            ) {
              pipeDisconnectTimer = setTimerFn(() => {
                pipeDisconnectTimer = undefined;
                if (
                  !shellHandoffDone &&
                  launcherLive &&
                  !stopping &&
                  !bridgeSessionEnded
                ) {
                  fail('START_FAILED');
                }
              }, 150);
            }
          }),
        );

        const launcherArgs = [
          '-NoLogo',
          '-NoProfile',
          '-NonInteractive',
          '-EncodedCommand',
          encodePowerShellCommand(POWERSHELL_HOST_LAUNCHER_COMMAND),
        ];
        const launcher = spawnPsHostFn(frame.shellFile, launcherArgs, {
          cwd: frame.cwd,
          env: launcherEnv,
        });
        psLauncher = launcher;
        launcherLive = true;
        removers.push(
          launcher.onExit((exitCode, signal) => {
            launcherLive = false;
            clearGraceTimers();
            try {
              server.close();
            } catch {
              /* pipe already closed */
            }
            if (!stopping && !finished) {
              if (shellHandoffDone) {
                bridgeSessionEnded = true;
                send({
                  ...deps.identity,
                  type: 'bridge-frame',
                  payload: {
                    ...deps.identity,
                    type: 'session-exit',
                    exitCode,
                    signal,
                  },
                });
              }
              send({ ...deps.identity, type: 'bridge-exit', exitCode, signal });
              finish();
            }
          }),
        );
        if (
          !Number.isSafeInteger(launcher.pid) ||
          !launcher.pid ||
          launcher.pid <= 0
        ) {
          fail('START_FAILED');
          return;
        }
        let hostPid: number;
        try {
          hostPid = await launcher.hostPid;
        } catch {
          if (stopping) await shutdown();
          else if (!finished) fail('START_FAILED');
          return;
        }
        if (Number.isSafeInteger(hostPid) && hostPid > 0) {
          hostPidValue = hostPid;
        }
        if (stopping || finished) {
          if (stopping) await shutdown();
          return;
        }
        if (hostPidValue === null) {
          fail('START_FAILED');
          return;
        }
        send({
          ...deps.identity,
          type: 'shell-host-spawned',
          pid: hostPidValue,
          launcherPid: launcher.pid,
        });
        if (pendingBridgeAuthPid !== null && !stopping && !finished) {
          send({
            ...deps.identity,
            type: 'bridge-spawned',
            pid: pendingBridgeAuthPid,
          });
        }
        while (pendingBridgeMessages.length > 0 && !stopping && !finished) {
          forwardBridgeMessage(pendingBridgeMessages.shift());
        }
        if (stopping) await shutdown();
        return;
      }

      // Store the returned handle even if spawn synchronously triggers disconnect.
      child = deps.spawn(
        deps.execPath,
        [bridgeFile, deps.identity.jobId, String(deps.identity.generation)],
        nativeLaunchOptions(root, false),
      );
      childLive = true;
      removers.push(
        child.onExit((exitCode, signal) => {
          childLive = false;
          if (disconnectTimer !== undefined) {
            clearTimerFn(disconnectTimer);
            disconnectTimer = undefined;
          }
          send({ ...deps.identity, type: 'bridge-exit', exitCode, signal });
          if (!stopping) finish();
        }),
      );
      removers.push(
        child.onMessage((raw) => {
          if (stopping || finished) return;
          try {
            send({
              ...deps.identity,
              type: 'bridge-frame',
              payload: (() => {
                const payload = parseBridgeToSupervisorFrame(
                  raw,
                  deps.identity,
                );
                if (payload.type === 'session-exit') bridgeSessionEnded = true;
                return payload;
              })(),
            });
          } catch {
            fail('PROTOCOL_ERROR');
          }
        }),
      );
      removers.push(
        child.onDisconnect(() => {
          if (
            childLive &&
            !stopping &&
            !bridgeSessionEnded &&
            disconnectTimer === undefined
          ) {
            disconnectTimer = setTimerFn(() => {
              disconnectTimer = undefined;
              if (childLive && !stopping && !bridgeSessionEnded) {
                fail('START_FAILED');
              }
            }, 150);
          }
        }),
      );
      if (!Number.isSafeInteger(child.pid) || !child.pid || child.pid <= 0) {
        fail('START_FAILED');
        return;
      }
      send({ ...deps.identity, type: 'bridge-spawned', pid: child.pid });
      if (stopping) await shutdown();
    } else if (pipeServer) {
      if (!launcherLive || stopping) {
        fail('PROTOCOL_ERROR');
        return;
      }
      if (frame.type === 'open-shell-go') {
        openShellGoSent = true;
      }
      pipeServer.send(frame);
    } else {
      if (!child || !childLive) {
        fail('PROTOCOL_ERROR');
        return;
      }
      child.send(frame);
    }
  };
  // Register before supervisor-ready and before any asynchronous validation/spawn.
  removers.push(
    deps.parent.onDisconnect(() => {
      stopping = true;
      queue = queue.then(shutdown).catch(shutdown);
    }),
  );
  removers.push(
    deps.parent.onMessage((raw) => {
      if (finished) return;
      let frame: NativeCoordinatorCommand;
      try {
        frame = sequence.accept(raw);
      } catch {
        fail('PROTOCOL_ERROR');
        return;
      }
      if (frame.type === 'stop') {
        stopping = true;
        queue = queue.then(shutdown).catch(shutdown);
        return;
      }
      queue = queue
        .then(() => handle(frame))
        .catch(() => {
          fail('START_FAILED');
        });
    }),
  );
  send({ ...deps.identity, type: 'supervisor-ready' });
  return { settled };
}

export interface INativeProcessPortProcess {
  readonly connected?: boolean;
  send?(
    frame: NativeSupervisorFrame | NativeBridgeFrame,
    callback: (error: Error | null) => void,
  ): unknown;
  on(event: 'message', listener: (raw: unknown) => void): unknown;
  on(event: 'disconnect', listener: () => void): unknown;
  off(event: 'message', listener: (raw: unknown) => void): unknown;
  off(event: 'disconnect', listener: () => void): unknown;
}
export function nativeProcessPort(
  target: INativeProcessPortProcess = process,
): INativeParentPort {
  let lost = false;
  let listening = false;
  const listeners = new Set<() => void>();
  const onLoss = () => {
    if (lost) return;
    lost = true;
    for (const listener of [...listeners]) listener();
  };
  return {
    send(frame) {
      if (lost || !target.connected || !target.send) {
        onLoss();
        throw new Error('IPC disconnected');
      }
      try {
        // Node emits an uncaught process error for asynchronous write failures
        // without a callback; route those failures through the same loss latch.
        target.send(frame, (error) => {
          if (error) onLoss();
        });
      } catch (error) {
        onLoss();
        throw error;
      }
    },
    onMessage(fn) {
      const onMessage = (raw: unknown) => {
        if (!lost) fn(raw);
      };
      target.on('message', onMessage);
      return () => {
        target.off('message', onMessage);
      };
    },
    onDisconnect(fn) {
      if (lost) {
        fn();
        return () => undefined;
      }
      const notify = () => {
        fn();
      };
      listeners.add(notify);
      if (!listening) {
        target.on('disconnect', onLoss);
        listening = true;
      }
      return () => {
        listeners.delete(notify);
        if (listening && listeners.size === 0) {
          target.off('disconnect', onLoss);
          listening = false;
        }
      };
    },
  };
}
export function nativeCliIdentity(
  argv: readonly string[],
): INativeSessionIdentity | null {
  if (argv.length !== 2 || !process.send || !process.connected) return null;
  const identity = { jobId: argv[0], generation: Number(argv[1]) };
  if (String(identity.generation) !== argv[1]) return null;
  try {
    parseCoordinatorToSupervisorFrame({ ...identity, type: 'stop' }, identity);
    return identity;
  } catch {
    return null;
  }
}
if (require.main === module) {
  const identity = nativeCliIdentity(process.argv.slice(2));
  if (!identity) process.exitCode = 1;
  else {
    const supervisor = createNativeConsoleSupervisor({
      identity,
      execPath: process.execPath,
      entryDir: __dirname,
      systemRoot: process.env.SystemRoot,
      fs,
      parent: nativeProcessPort(),
      spawn: spawnNativeNode,
      async taskkill(file, args, timeout) {
        const result = await execa(file, args, {
          timeout,
          windowsHide: true,
          shell: false,
          stdin: 'ignore',
          stdout: 'ignore',
          stderr: 'ignore',
          preferLocal: false,
          reject: false,
        });
        if (result.exitCode !== 0) throw new Error('Cleanup unconfirmed');
      },
    });
    void supervisor.settled.then(() => {
      if (process.connected) process.disconnect();
    });
  }
}
