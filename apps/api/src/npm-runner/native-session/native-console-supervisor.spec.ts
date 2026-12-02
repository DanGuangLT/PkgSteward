import {
  createNativeConsoleSupervisor,
  nativeLaunchOptions,
  nativeProcessPort,
  POWERSHELL_BRIDGE_BOOTSTRAP_COMMAND,
  POWERSHELL_HOST_LAUNCHER_COMMAND,
  spawnNativeNode,
  type INativeChild,
  type INativeParentPort,
  type IPowerShellHostChild,
} from './native-console-supervisor';
import type { INamedPipeBridgeServer } from './native-pipe';
import { EventEmitter } from 'node:events';
import { execa } from 'execa';
jest.mock('execa', () => ({ execa: jest.fn() }));
import type {
  NativeBridgeFrame,
  NativeCoordinatorCommand,
  NativeSupervisorFrame,
} from './native-protocol';

const identity = {
  jobId: '11111111-1111-4111-8111-111111111111',
  generation: 1,
};
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
function setup(parent?: INativeParentPort) {
  let message!: (raw: unknown) => void;
  let disconnect!: () => void;
  let childMessage!: (raw: unknown) => void;
  let childExit!: (code: number | null, signal: string | null) => void;
  let childDisconnect!: () => void;
  const remove = jest.fn();
  const child = {
    pid: 20,
    send: jest.fn(),
    disconnect: jest.fn(),
    onMessage: (fn) => {
      childMessage = fn;
      return remove;
    },
    onExit: (fn) => {
      childExit = fn;
      return remove;
    },
    onDisconnect: (fn) => {
      childDisconnect = fn;
      return remove;
    },
  } satisfies INativeChild;
  const send = jest.fn((frame: NativeSupervisorFrame) => {
    void frame;
  });
  const spawn = jest.fn().mockReturnValue(child);
  const taskkill = jest.fn().mockResolvedValue(undefined);
  const stat = {
    dev: 1,
    ino: 1,
    size: 1,
    mtimeMs: 1,
    ctimeMs: 1,
    isFile: () => true,
    isSymbolicLink: () => false,
  };
  const fs = {
    lstat: jest.fn().mockResolvedValue(stat),
    realpath: jest.fn((file: string) => Promise.resolve(file)),
  };
  const supervisor = createNativeConsoleSupervisor({
    identity,
    execPath: 'C:\\node\\node.exe',
    entryDir: 'C:\\PkgSteward\\dist\\npm-runner\\native-session',
    systemRoot: 'C:\\Windows',
    fs,
    parent: parent ?? {
      send,
      onMessage: (fn) => {
        message = fn;
        return remove;
      },
      onDisconnect: (fn) => {
        disconnect = fn;
        return remove;
      },
    },
    spawn,
    taskkill,
  });
  const request = (frame: object) => message({ ...identity, ...frame });
  return {
    supervisor,
    request,
    disconnect: () => disconnect(),
    childMessage: (raw: unknown) => childMessage(raw),
    childExit: (code: number | null) => childExit(code, null),
    childDisconnect: () => childDisconnect(),
    child,
    spawn,
    taskkill,
    send,
    fs,
  };
}
describe('native supervisor', () => {
  it('latches asynchronous parent send failure while connected, awaits one bridge cleanup and removes listeners', async () => {
    const callbacks: ((error: Error | null) => void)[] = [];
    const target = Object.assign(new EventEmitter(), {
      connected: true,
      send: jest.fn(
        (frame: unknown, callback?: (error: Error | null) => void) => {
          void frame;
          if (callback) callbacks.push(callback);
          return true;
        },
      ),
    });
    const s = setup(nativeProcessPort(target));
    expect(callbacks).toHaveLength(1);
    target.emit('message', {
      ...identity,
      type: 'spawn-bridge',
      execPath: 'C:\\node\\node.exe',
    });
    await flush();
    target.emit('message', {
      ...identity,
      type: 'init',
      initialFile: 'C:\\node\\node.exe',
      initialArgs: [],
      cwd: 'C:\\project',
      env: {},
      shell: 'cmd',
      shellFile: 'C:\\Windows\\System32\\cmd.exe',
      shellArgs: ['/d'],
      shellEnv: {},
    });
    await flush();
    expect(s.child.send).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'init' }),
    );
    let release!: () => void;
    s.taskkill.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    s.childMessage({
      ...identity,
      type: 'initial-result',
      exitCode: 0,
      signal: null,
    });
    const failure = callbacks.at(-1)!;
    expect(() => failure(new Error('EPIPE'))).not.toThrow();
    // Failure latch must fence this valid late go before any queued cleanup runs.
    target.emit('message', { ...identity, type: 'open-shell-go' });
    failure(new Error('EPIPE duplicate'));
    target.emit('disconnect');
    await flush();
    expect(target.connected).toBe(true);
    expect(
      s.child.send.mock.calls.some(
        ([frame]) =>
          (frame as NativeCoordinatorCommand).type === 'open-shell-go',
      ),
    ).toBe(false);
    expect(s.taskkill).toHaveBeenCalledTimes(1);
    const settled = jest.fn();
    void s.supervisor.settled.then(settled);
    await flush();
    expect(settled).not.toHaveBeenCalled();
    release();
    await s.supervisor.settled;
    expect(target.listenerCount('message')).toBe(0);
    expect(target.listenerCount('disconnect')).toBe(0);
    failure(new Error('late callback'));
    await flush();
    expect(s.taskkill).toHaveBeenCalledTimes(1);
  });
  it('adapts execa10 native child IPC/events and consumes send errors', () => {
    const native = Object.assign(new EventEmitter(), {
      connected: true,
      send: jest.fn(),
      disconnect: jest.fn(),
    });
    const result = Object.assign(Promise.resolve({ exitCode: 0 }), {
      pid: 12,
      nodeChildProcess: native,
    });
    jest.mocked(execa).mockReturnValue(result as never);
    const child = spawnNativeNode(
      'C:\\node\\node.exe',
      [],
      nativeLaunchOptions('C:\\Windows', true),
    );
    const received = jest.fn();
    const exited = jest.fn();
    const remove = child.onMessage(received);
    child.onExit(exited);
    native.emit('message', { value: true });
    expect(received).toHaveBeenCalledWith({ value: true });
    child.send({ ...identity, type: 'stop' });
    expect(native.send).toHaveBeenCalled();
    native.emit('exit', 0, null);
    native.emit('error', new Error('late'));
    expect(exited).toHaveBeenCalledTimes(1);
    remove();
    expect(native.listenerCount('message')).toBe(0);
  });
  it('derives sibling bridge and launches an attached visible bridge with isolated IPC', async () => {
    const s = setup();
    s.request({ type: 'spawn-bridge', execPath: 'C:\\node\\node.exe' });
    await flush();
    expect(s.spawn).toHaveBeenCalledWith(
      'C:\\node\\node.exe',
      [
        'C:\\PkgSteward\\dist\\npm-runner\\native-session\\native-console-entry.js',
        identity.jobId,
        '1',
      ],
      expect.objectContaining({
        detached: false,
        windowsHide: false,
        ipc: true,
        shell: false,
        extendEnv: false,
        env: { SystemRoot: 'C:\\Windows', Path: 'C:\\Windows\\System32' },
      }),
    );
    expect(s.send).toHaveBeenCalledWith({
      ...identity,
      type: 'bridge-spawned',
      pid: 20,
    });
    const frame = { ...identity, type: 'bridge-ready', pid: 20 };
    s.childMessage(frame);
    expect(s.send).toHaveBeenLastCalledWith({
      ...identity,
      type: 'bridge-frame',
      payload: frame,
    });
    s.childExit(0);
    await s.supervisor.settled;
  });
  it('awaits taskkill before settling on parent disconnect, including a child born during disconnect', async () => {
    const s = setup();
    let release!: () => void;
    s.taskkill.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    s.spawn.mockImplementation(() => {
      s.disconnect();
      return s.child;
    });
    s.request({ type: 'spawn-bridge', execPath: 'C:\\node\\node.exe' });
    await flush();
    expect(s.taskkill).toHaveBeenCalledWith(
      'C:\\Windows\\System32\\taskkill.exe',
      ['/PID', '20', '/T', '/F'],
      10_000,
    );
    const settled = jest.fn();
    void s.supervisor.settled.then(settled);
    await flush();
    expect(settled).not.toHaveBeenCalled();
    release();
    await s.supervisor.settled;
    expect(s.child.send).toHaveBeenCalledWith({
      ...identity,
      type: 'stop',
    } satisfies NativeCoordinatorCommand);
  });
  it('rejects bridge envelope spoofing instead of forwarding coordinator lifecycle events', async () => {
    const s = setup();
    s.request({ type: 'spawn-bridge', execPath: 'C:\\node\\node.exe' });
    await flush();
    s.childMessage({ ...identity, type: 'bridge-spawned', pid: 99 });
    await flush();
    expect(s.send).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'supervisor-error',
        code: 'PROTOCOL_ERROR',
      }),
    );
    await s.supervisor.settled;
    expect(s.taskkill).toHaveBeenCalledTimes(1);
  });
  it('never launches after stop during entry validation', async () => {
    const s = setup();
    s.request({ type: 'spawn-bridge', execPath: 'C:\\node\\node.exe' });
    s.request({ type: 'stop' });
    await s.supervisor.settled;
    expect(s.spawn).not.toHaveBeenCalled();
  });
  it('allows normal bridge disconnect after its session-exit without a false supervisor error', async () => {
    const s = setup();
    s.request({ type: 'spawn-bridge', execPath: 'C:\\node\\node.exe' });
    await flush();
    s.childMessage({
      ...identity,
      type: 'session-exit',
      exitCode: 0,
      signal: null,
    });
    s.childDisconnect();
    s.childExit(0);
    await s.supervisor.settled;
    expect(
      s.send.mock.calls.some(([frame]) => frame.type === 'supervisor-error'),
    ).toBe(false);
  });

  it('in powershell mode, launches visible powershell.exe host via signed launcher constants, hands off on shell-handoff, and relays session-exit', async () => {
    let message!: (raw: unknown) => void;
    let disconnect!: () => void;
    let pipeAuth!: (pid: number) => void;
    let pipeMsg!: (raw: unknown) => void;
    let pipeDisc!: () => void;
    let hostExit!: (code: number | null, signal: string | null) => void;
    const remove = jest.fn();
    const sentToParent: (NativeSupervisorFrame | NativeBridgeFrame)[] = [];
    const sentToPipe: unknown[] = [];
    const closePipe = jest.fn();

    const pipeServer: INamedPipeBridgeServer = {
      ready: Promise.resolve(),
      onAuthenticated(fn) {
        pipeAuth = fn;
        return remove;
      },
      send(frame) {
        sentToPipe.push(frame);
      },
      onMessage(fn) {
        pipeMsg = fn;
        return remove;
      },
      onDisconnect(fn) {
        pipeDisc = fn;
        return remove;
      },
      close: closePipe,
    };
    const createPipeServer = jest.fn(() => pipeServer);
    const killLauncher = jest.fn();
    let resolveHostPid!: (pid: number) => void;
    const psHost: IPowerShellHostChild = {
      pid: 405,
      hostPid: new Promise<number>((r) => {
        resolveHostPid = r;
      }),
      onExit(fn) {
        hostExit = fn;
        return remove;
      },
      kill: killLauncher,
    };
    const spawnPowerShellHost = jest.fn(() => psHost);
    const stat = {
      dev: 1,
      ino: 1,
      size: 1,
      mtimeMs: 1,
      ctimeMs: 1,
      isFile: () => true,
      isSymbolicLink: () => false,
    };
    const supervisor = createNativeConsoleSupervisor({
      identity,
      execPath: 'C:\\node\\node.exe',
      entryDir: 'C:\\PkgSteward\\dist\\npm-runner\\native-session',
      systemRoot: 'C:\\Windows',
      fs: {
        lstat: jest.fn().mockResolvedValue(stat),
        realpath: jest.fn((file: string) => Promise.resolve(file)),
      },
      parent: {
        send: (frame) => sentToParent.push(frame),
        onMessage: (fn) => {
          message = fn;
          return remove;
        },
        onDisconnect: (fn) => {
          disconnect = fn;
          return remove;
        },
      },
      spawn: jest.fn(),
      taskkill: jest.fn().mockResolvedValue(undefined),
      spawnPowerShellHost,
      createPipeServer,
    });
    void disconnect;
    void pipeDisc;

    expect(POWERSHELL_HOST_LAUNCHER_COMMAND).not.toContain('Add-Type');
    expect(POWERSHELL_BRIDGE_BOOTSTRAP_COMMAND).not.toContain('Bypass');

    message({
      ...identity,
      type: 'spawn-bridge',
      execPath: 'C:\\node\\node.exe',
      shell: 'powershell',
      shellFile:
        'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      cwd: 'D:\\project',
      shellEnv: { USERPROFILE: 'C:\\Users\\TEST' },
    });
    await flush();

    expect(createPipeServer).toHaveBeenCalledTimes(1);
    expect(spawnPowerShellHost).toHaveBeenCalledTimes(1);
    const launchCall = spawnPowerShellHost.mock.calls[0] as unknown as [
      string,
      string[],
      { cwd: string; env: Record<string, string | undefined> },
    ];
    expect(launchCall[0]).toBe(
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    );
    expect(launchCall[1]).toEqual([
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(POWERSHELL_HOST_LAUNCHER_COMMAND, 'utf16le').toString(
        'base64',
      ),
    ]);
    expect(launchCall[2].cwd).toBe('D:\\project');
    expect(launchCall[2].env).toMatchObject({
      PKGSTEWARD_HOST_FILE:
        'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      PKGSTEWARD_HOST_CWD: 'D:\\project',
      PKGSTEWARD_NODE: 'C:\\node\\node.exe',
      PKGSTEWARD_BRIDGE_ARG:
        '"C:\\PkgSteward\\dist\\npm-runner\\native-session\\native-console-entry.js" 11111111-1111-4111-8111-111111111111 1',
    });

    resolveHostPid(410);
    await flush();
    expect(sentToParent).toContainEqual({
      ...identity,
      type: 'shell-host-spawned',
      pid: 410,
      launcherPid: 405,
    });

    pipeAuth(420);
    expect(sentToParent).toContainEqual({
      ...identity,
      type: 'bridge-spawned',
      pid: 420,
    });

    pipeMsg({ ...identity, type: 'bridge-ready', pid: 420 });
    message({
      ...identity,
      type: 'init',
      initialFile: 'C:\\node\\node.exe',
      initialArgs: ['pnpm.cjs', 'dev'],
      cwd: 'D:\\project',
      env: {},
      shell: 'powershell',
      shellFile:
        'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      shellArgs: ['-NoLogo', '-NoProfile'],
      shellEnv: {},
    });
    await flush();
    expect(sentToPipe).toContainEqual(
      expect.objectContaining({ type: 'init' }),
    );

    pipeMsg({ ...identity, type: 'initial-result', exitCode: 0, signal: null });
    message({ ...identity, type: 'open-shell-go' });
    await flush();
    expect(sentToPipe).toContainEqual({ ...identity, type: 'open-shell-go' });

    pipeMsg({ ...identity, type: 'shell-handoff' });
    expect(closePipe).toHaveBeenCalledTimes(1);
    expect(sentToParent).toContainEqual({
      ...identity,
      type: 'bridge-frame',
      payload: { ...identity, type: 'shell-spawned', pid: 410 },
    });

    // Pipe disconnect after handoff does NOT trigger START_FAILED
    pipeDisc();
    await flush();
    expect(sentToParent.some((f) => f.type === 'supervisor-error')).toBe(false);

    hostExit(0, null);
    await supervisor.settled;
    expect(sentToParent).toContainEqual({
      ...identity,
      type: 'bridge-frame',
      payload: {
        ...identity,
        type: 'session-exit',
        exitCode: 0,
        signal: null,
      },
    });
    expect(sentToParent).toContainEqual({
      ...identity,
      type: 'bridge-exit',
      exitCode: 0,
      signal: null,
    });
  });

  it('in powershell mode, reports bridge-exit (window_closed) when host closes before handoff and kills both host & launcher on stop', async () => {
    let message!: (raw: unknown) => void;
    let hostExit!: (code: number | null, signal: string | null) => void;
    const remove = jest.fn();
    const sentToParent: (NativeSupervisorFrame | NativeBridgeFrame)[] = [];
    const taskkill = jest.fn().mockResolvedValue(undefined);
    const createPipeServer = jest.fn(() => ({
      ready: Promise.resolve(),
      onAuthenticated: () => remove,
      send: jest.fn(),
      onMessage: () => remove,
      onDisconnect: () => remove,
      close: jest.fn(),
    }));
    const spawnPowerShellHost = jest.fn(() => ({
      pid: 405,
      hostPid: Promise.resolve(410),
      onExit: (fn: (code: number | null, signal: string | null) => void) => {
        hostExit = fn;
        return remove;
      },
      kill: jest.fn(),
    }));
    const stat = {
      dev: 1,
      ino: 1,
      size: 1,
      mtimeMs: 1,
      ctimeMs: 1,
      isFile: () => true,
      isSymbolicLink: () => false,
    };

    const supervisor = createNativeConsoleSupervisor({
      identity,
      execPath: 'C:\\node\\node.exe',
      entryDir: 'C:\\PkgSteward\\dist\\npm-runner\\native-session',
      systemRoot: 'C:\\Windows',
      fs: {
        lstat: jest.fn().mockResolvedValue(stat),
        realpath: jest.fn((file: string) => Promise.resolve(file)),
      },
      parent: {
        send: (frame) => sentToParent.push(frame),
        onMessage: (fn) => {
          message = fn;
          return remove;
        },
        onDisconnect: () => remove,
      },
      spawn: jest.fn(),
      taskkill,
      spawnPowerShellHost,
      createPipeServer,
    });

    message({
      ...identity,
      type: 'spawn-bridge',
      execPath: 'C:\\node\\node.exe',
      shell: 'powershell',
      shellFile:
        'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      cwd: 'D:\\project',
      shellEnv: {},
    });
    await flush();
    hostExit(1, null);
    await supervisor.settled;

    expect(sentToParent.some((f) => f.type === 'supervisor-error')).toBe(false);
    expect(sentToParent).toContainEqual({
      ...identity,
      type: 'bridge-exit',
      exitCode: 1,
      signal: null,
    });

    // Stop kills both hostPid (410) and launcherPid (405)
    let message2!: (raw: unknown) => void;
    const sup2 = createNativeConsoleSupervisor({
      identity,
      execPath: 'C:\\node\\node.exe',
      entryDir: 'C:\\PkgSteward\\dist\\npm-runner\\native-session',
      systemRoot: 'C:\\Windows',
      fs: {
        lstat: jest.fn().mockResolvedValue(stat),
        realpath: jest.fn((file: string) => Promise.resolve(file)),
      },
      parent: {
        send: jest.fn(),
        onMessage: (fn) => {
          message2 = fn;
          return remove;
        },
        onDisconnect: () => remove,
      },
      spawn: jest.fn(),
      taskkill,
      spawnPowerShellHost,
      createPipeServer,
    });
    message2({
      ...identity,
      type: 'spawn-bridge',
      execPath: 'C:\\node\\node.exe',
      shell: 'powershell',
      shellFile:
        'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      cwd: 'D:\\project',
      shellEnv: {},
    });
    await flush();
    message2({ ...identity, type: 'stop' });
    await sup2.settled;

    expect(taskkill).toHaveBeenCalledWith(
      'C:\\Windows\\System32\\taskkill.exe',
      ['/PID', '410', '/T', '/F'],
      10_000,
    );
    expect(taskkill).toHaveBeenCalledWith(
      'C:\\Windows\\System32\\taskkill.exe',
      ['/PID', '405', '/T', '/F'],
      10_000,
    );
  });

  it('in cmd mode, lets imminent bridge exit win over disconnect without emitting a false START_FAILED', async () => {
    const timers: { cb: () => void; cleared: boolean }[] = [];
    let childExit!: (code: number | null, signal: string | null) => void;
    let childDisconnect!: () => void;
    let message!: (raw: unknown) => void;
    const sent: (NativeSupervisorFrame | NativeBridgeFrame)[] = [];
    const child: INativeChild = {
      pid: 20,
      send: jest.fn(),
      disconnect: jest.fn(),
      onMessage: () => () => undefined,
      onExit: (fn) => {
        childExit = fn;
        return () => undefined;
      },
      onDisconnect: (fn) => {
        childDisconnect = fn;
        return () => undefined;
      },
    };
    const stat = {
      dev: 1,
      ino: 1,
      size: 1,
      mtimeMs: 1,
      ctimeMs: 1,
      isFile: () => true,
      isSymbolicLink: () => false,
    };
    const supervisor = createNativeConsoleSupervisor({
      identity,
      execPath: 'C:\\node\\node.exe',
      entryDir: 'C:\\PkgSteward\\dist\\npm-runner\\native-session',
      systemRoot: 'C:\\Windows',
      fs: {
        lstat: jest.fn().mockResolvedValue(stat),
        realpath: jest.fn((file: string) => Promise.resolve(file)),
      },
      parent: {
        send: (frame) => sent.push(frame),
        onMessage: (fn) => {
          message = fn;
          return () => undefined;
        },
        onDisconnect: () => () => undefined,
      },
      spawn: jest.fn().mockReturnValue(child),
      taskkill: jest.fn().mockResolvedValue(undefined),
      setTimer: (cb) => {
        const entry = { cb, cleared: false };
        timers.push(entry);
        return entry as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimer: (handle) => {
        (handle as unknown as { cleared: boolean }).cleared = true;
      },
    });
    message({
      ...identity,
      type: 'spawn-bridge',
      execPath: 'C:\\node\\node.exe',
    });
    await flush();

    // Disconnect arrives before exit (window X-close race)
    childDisconnect();
    expect(timers).toHaveLength(1);
    expect(sent.some((f) => f.type === 'supervisor-error')).toBe(false);

    childExit(1, null);
    await supervisor.settled;
    expect(timers[0].cleared).toBe(true);
    expect(sent.some((f) => f.type === 'supervisor-error')).toBe(false);
    expect(sent).toContainEqual({
      ...identity,
      type: 'bridge-exit',
      exitCode: 1,
      signal: null,
    });
  });

  it('in powershell mode, buffers early pipe auth and frames until shell-host-spawned is emitted, and still kills hostPid if stop races hostPid resolution', async () => {
    let message!: (raw: unknown) => void;
    let pipeAuth!: (pid: number) => void;
    let pipeMsg!: (raw: unknown) => void;
    let resolveHostPid!: (pid: number) => void;
    const sent: (NativeSupervisorFrame | NativeBridgeFrame)[] = [];
    const taskkill = jest.fn().mockResolvedValue(undefined);
    const stat = {
      dev: 1,
      ino: 1,
      size: 1,
      mtimeMs: 1,
      ctimeMs: 1,
      isFile: () => true,
      isSymbolicLink: () => false,
    };
    const supervisor = createNativeConsoleSupervisor({
      identity,
      execPath: 'C:\\node\\node.exe',
      entryDir: 'C:\\PkgSteward\\dist\\npm-runner\\native-session',
      systemRoot: 'C:\\Windows',
      fs: {
        lstat: jest.fn().mockResolvedValue(stat),
        realpath: jest.fn((file: string) => Promise.resolve(file)),
      },
      parent: {
        send: (frame) => sent.push(frame),
        onMessage: (fn) => {
          message = fn;
          return () => undefined;
        },
        onDisconnect: () => () => undefined,
      },
      spawn: jest.fn(),
      taskkill,
      createPipeServer: () => ({
        ready: Promise.resolve(),
        onAuthenticated: (fn) => {
          pipeAuth = fn;
          return () => undefined;
        },
        send: jest.fn(),
        onMessage: (fn) => {
          pipeMsg = fn;
          return () => undefined;
        },
        onDisconnect: () => () => undefined,
        close: jest.fn(),
      }),
      spawnPowerShellHost: () => ({
        pid: 405,
        hostPid: new Promise<number>((r) => {
          resolveHostPid = r;
        }),
        onExit: () => () => undefined,
        kill: jest.fn(),
      }),
    });

    message({
      ...identity,
      type: 'spawn-bridge',
      execPath: 'C:\\node\\node.exe',
      shell: 'powershell',
      shellFile:
        'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      cwd: 'D:\\project',
      shellEnv: {},
    });
    await flush();

    // Pipe connects & sends bridge-ready BEFORE launcher.hostPid resolves
    pipeAuth(420);
    pipeMsg({ ...identity, type: 'bridge-ready', pid: 420 });
    expect(sent.map((f) => f.type)).toEqual(['supervisor-ready']);

    resolveHostPid(410);
    await flush();
    expect(sent.map((f) => f.type)).toEqual([
      'supervisor-ready',
      'shell-host-spawned',
      'bridge-spawned',
      'bridge-frame',
    ]);

    message({ ...identity, type: 'stop' });
    await supervisor.settled;
    expect(taskkill).toHaveBeenCalledWith(
      'C:\\Windows\\System32\\taskkill.exe',
      ['/PID', '410', '/T', '/F'],
      10_000,
    );
  });
});
