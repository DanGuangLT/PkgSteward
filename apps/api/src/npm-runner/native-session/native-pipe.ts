import { randomBytes, timingSafeEqual } from 'node:crypto';
import * as net from 'node:net';
import type { INativeParentPort } from '@/npm-runner/native-session/native-console-supervisor';
import type {
  INativeSessionIdentity,
  NativeBridgeCommand,
  NativeBridgeFrame,
  NativeSupervisorFrame,
} from '@/npm-runner/native-session/native-protocol';
import { NATIVE_LIMITS } from '@/npm-runner/native-session/native-protocol';

const MAX_AUTH_LINE_BYTES = 64 * 1024;
const DEFAULT_AUTH_TIMEOUT_MS = 15_000;

export interface IPipeSocket {
  readonly destroyed?: boolean;
  setEncoding?(encoding: BufferEncoding): unknown;
  write(chunk: string): boolean;
  destroy(): unknown;
  on(event: 'data', listener: (chunk: string | Buffer) => void): unknown;
  on(event: 'connect', listener: () => void): unknown;
  on(event: 'close', listener: (hadError: boolean) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export interface IPipeServer {
  listen(path: string, listeningListener?: () => void): unknown;
  close(callback?: (err?: Error) => void): unknown;
  on(event: 'listening', listener: () => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export interface IPipeNet {
  createServer(connectionListener: (socket: IPipeSocket) => void): IPipeServer;
  connect(path: string): IPipeSocket;
}

export interface INamedPipeBridgeServer {
  ready: Promise<void>;
  onAuthenticated(listener: (pid: number) => void): () => void;
  send(frame: NativeBridgeCommand): void;
  onMessage(listener: (raw: unknown) => void): () => void;
  onDisconnect(listener: () => void): () => void;
  close(): void;
}

export interface IPipeCredentials {
  pipePath: string;
  token: string;
}

export function generatePipeCredentials(
  identity: INativeSessionIdentity,
): IPipeCredentials {
  const nonce = randomBytes(8).toString('hex');
  const token = randomBytes(32).toString('hex');
  return {
    pipePath: `\\\\.\\pipe\\pkgsteward-native-${identity.jobId}-${identity.generation}-${nonce}`,
    token,
  };
}

function constantTimeTokenMatch(expected: string, actual: string): boolean {
  const expectedBuf = Buffer.from(expected, 'utf8');
  const actualBuf = Buffer.from(actual, 'utf8');
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, actualBuf);
}

function parseAuthFrame(
  line: string,
  expectedIdentity: INativeSessionIdentity,
  expectedToken: string,
): number | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }
  const proto: unknown = Object.getPrototypeOf(parsed);
  if (proto !== Object.prototype && proto !== null) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  const keys = Reflect.ownKeys(record);
  const expectedKeys = ['jobId', 'generation', 'type', 'token', 'pid'];
  if (
    keys.length !== expectedKeys.length ||
    keys.some((k) => typeof k !== 'string' || !expectedKeys.includes(k))
  ) {
    return null;
  }
  if (
    record.jobId !== expectedIdentity.jobId ||
    record.generation !== expectedIdentity.generation ||
    record.type !== 'bridge-auth' ||
    typeof record.token !== 'string' ||
    typeof record.pid !== 'number' ||
    !Number.isSafeInteger(record.pid) ||
    record.pid <= 0
  ) {
    return null;
  }
  if (!constantTimeTokenMatch(expectedToken, record.token)) {
    return null;
  }
  return record.pid;
}

function wireNdjsonReader(
  socket: IPipeSocket,
  getLimitBytes: () => number,
  onLine: (line: string) => void,
  onFailure: () => void,
): void {
  let buffer = '';
  let bufferedBytes = 0;
  let failed = false;

  const fail = () => {
    if (failed) return;
    failed = true;
    buffer = '';
    bufferedBytes = 0;
    onFailure();
  };

  socket.setEncoding?.('utf8');
  socket.on('data', (rawChunk) => {
    if (failed) return;
    const chunk =
      typeof rawChunk === 'string' ? rawChunk : rawChunk.toString('utf8');
    bufferedBytes += Buffer.byteLength(chunk, 'utf8');
    buffer += chunk;

    // Enforce limit even before a newline arrives to prevent unbounded buffering.
    const preLimit = getLimitBytes();
    const firstNewline = buffer.indexOf('\n');
    if (firstNewline === -1 && bufferedBytes > preLimit) {
      fail();
      return;
    }

    let start = 0;
    while (!failed) {
      const idx = buffer.indexOf('\n', start);
      if (idx === -1) break;
      let line = buffer.slice(start, idx);
      if (line.endsWith('\r')) {
        line = line.slice(0, -1);
      }
      start = idx + 1;
      const lineBytes = Buffer.byteLength(line, 'utf8');
      if (lineBytes > getLimitBytes()) {
        fail();
        return;
      }
      if (line.length > 0) {
        onLine(line);
      }
    }
    if (!failed && start > 0) {
      buffer = buffer.slice(start);
      bufferedBytes = Buffer.byteLength(buffer, 'utf8');
      if (bufferedBytes > getLimitBytes()) {
        fail();
      }
    }
  });
}

export function createNamedPipeBridgeServer(options: {
  pipePath: string;
  token: string;
  identity: INativeSessionIdentity;
  authTimeoutMs?: number;
  netModule?: IPipeNet;
  setTimer?: (
    callback: () => void,
    ms: number,
  ) => ReturnType<typeof setTimeout>;
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
}): INamedPipeBridgeServer {
  const netImpl: IPipeNet = options.netModule ?? net;
  const setTimerFn = options.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
  const clearTimerFn = options.clearTimer ?? ((h) => clearTimeout(h));
  const authTimeoutMs = options.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;

  let activeSocket: IPipeSocket | null = null;
  let accepted = false;
  let authenticated = false;
  let closed = false;
  let disconnected = false;
  let readySettled = false;
  let authTimer: ReturnType<typeof setTimeout> | undefined;

  const authListeners = new Set<(pid: number) => void>();
  const messageListeners = new Set<(raw: unknown) => void>();
  const disconnectListeners = new Set<() => void>();

  const clearAuthTimer = () => {
    if (authTimer !== undefined) {
      clearTimerFn(authTimer);
      authTimer = undefined;
    }
  };

  const emitDisconnect = () => {
    if (disconnected) return;
    disconnected = true;
    clearAuthTimer();
    for (const listener of [...disconnectListeners]) {
      listener();
    }
  };

  const closeAll = () => {
    if (closed) return;
    closed = true;
    clearAuthTimer();
    const sock = activeSocket;
    activeSocket = null;
    if (sock && !sock.destroyed) {
      try {
        sock.destroy();
      } catch {
        /* best-effort socket teardown */
      }
    }
    try {
      server.close();
    } catch {
      /* best-effort server close */
    }
    emitDisconnect();
  };

  let resolveReady!: () => void;
  let rejectReady!: (err: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  // Avoid unhandled rejection if caller shuts down before awaiting ready.
  void ready.catch(() => undefined);

  const server = netImpl.createServer((socket) => {
    if (closed || accepted) {
      try {
        socket.destroy();
      } catch {
        /* reject extra connection */
      }
      return;
    }
    accepted = true;
    activeSocket = socket;
    // Close listener immediately after first connection arrives.
    try {
      server.close();
    } catch {
      /* server closing */
    }

    const failSocket = () => {
      try {
        socket.destroy();
      } catch {
        /* best-effort socket teardown */
      }
      closeAll();
    };

    socket.on('error', () => {
      failSocket();
    });
    socket.on('close', () => {
      emitDisconnect();
    });

    wireNdjsonReader(
      socket,
      () => (authenticated ? NATIVE_LIMITS.maxFrameBytes : MAX_AUTH_LINE_BYTES),
      (line) => {
        if (closed) return;
        if (!authenticated) {
          const pid = parseAuthFrame(line, options.identity, options.token);
          if (pid === null) {
            failSocket();
            return;
          }
          authenticated = true;
          clearAuthTimer();
          for (const listener of [...authListeners]) {
            listener(pid);
          }
          return;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          failSocket();
          return;
        }
        for (const listener of [...messageListeners]) {
          listener(parsed);
        }
      },
      failSocket,
    );
  });

  server.on('error', (err) => {
    if (!readySettled) {
      readySettled = true;
      rejectReady(err);
    }
    closeAll();
  });

  server.listen(options.pipePath, () => {
    if (!readySettled) {
      readySettled = true;
      if (closed) {
        rejectReady(new Error('Pipe server closed before listening'));
        return;
      }
      if (!authenticated && authTimeoutMs > 0) {
        authTimer = setTimerFn(() => {
          if (!authenticated && !closed) {
            closeAll();
          }
        }, authTimeoutMs);
      }
      resolveReady();
    }
  });

  return {
    ready,
    onAuthenticated(fn) {
      authListeners.add(fn);
      return () => {
        authListeners.delete(fn);
      };
    },
    send(frame) {
      if (closed || !authenticated || !activeSocket || activeSocket.destroyed) {
        throw new Error('Named pipe bridge is not connected');
      }
      const line = `${JSON.stringify(frame)}\n`;
      if (Buffer.byteLength(line, 'utf8') > NATIVE_LIMITS.maxFrameBytes + 1) {
        throw new Error('Frame exceeds named pipe size budget');
      }
      activeSocket.write(line);
    },
    onMessage(fn) {
      messageListeners.add(fn);
      return () => {
        messageListeners.delete(fn);
      };
    },
    onDisconnect(fn) {
      if (disconnected) {
        fn();
        return () => undefined;
      }
      disconnectListeners.add(fn);
      return () => {
        disconnectListeners.delete(fn);
      };
    },
    close() {
      if (!readySettled) {
        readySettled = true;
        rejectReady(new Error('Pipe server closed'));
      }
      closeAll();
    },
  };
}

export function createNamedPipeParentPort(options: {
  pipePath: string;
  token: string;
  identity: INativeSessionIdentity;
  pid: number;
  netModule?: IPipeNet;
}): INativeParentPort {
  const netImpl: IPipeNet = options.netModule ?? net;
  let connected = false;
  let lost = false;
  const pendingOutbound: string[] = [];
  const messageListeners = new Set<(raw: unknown) => void>();
  const disconnectListeners = new Set<() => void>();

  const socket = netImpl.connect(options.pipePath);

  const onLoss = () => {
    if (lost) return;
    lost = true;
    pendingOutbound.length = 0;
    try {
      if (!socket.destroyed) socket.destroy();
    } catch {
      /* socket already torn down */
    }
    for (const listener of [...disconnectListeners]) {
      listener();
    }
  };

  socket.on('error', onLoss);
  socket.on('close', onLoss);

  socket.on('connect', () => {
    if (lost) return;
    connected = true;
    try {
      const authLine = `${JSON.stringify({
        jobId: options.identity.jobId,
        generation: options.identity.generation,
        type: 'bridge-auth',
        token: options.token,
        pid: options.pid,
      })}\n`;
      socket.write(authLine);
      while (pendingOutbound.length > 0 && !lost) {
        const nextLine = pendingOutbound.shift()!;
        socket.write(nextLine);
      }
    } catch {
      onLoss();
    }
  });

  wireNdjsonReader(
    socket,
    () => NATIVE_LIMITS.maxFrameBytes,
    (line) => {
      if (lost) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        onLoss();
        return;
      }
      for (const listener of [...messageListeners]) {
        listener(parsed);
      }
    },
    onLoss,
  );

  return {
    send(frame: NativeSupervisorFrame | NativeBridgeFrame) {
      if (lost) {
        throw new Error('Named pipe disconnected');
      }
      const line = `${JSON.stringify(frame)}\n`;
      if (Buffer.byteLength(line, 'utf8') > NATIVE_LIMITS.maxFrameBytes + 1) {
        onLoss();
        throw new Error('Frame exceeds named pipe size budget');
      }
      if (!connected) {
        pendingOutbound.push(line);
        return;
      }
      try {
        socket.write(line);
      } catch (error) {
        onLoss();
        throw error;
      }
    },
    onMessage(fn) {
      messageListeners.add(fn);
      return () => {
        messageListeners.delete(fn);
      };
    },
    onDisconnect(fn) {
      if (lost) {
        fn();
        return () => undefined;
      }
      disconnectListeners.add(fn);
      return () => {
        disconnectListeners.delete(fn);
      };
    },
  };
}
