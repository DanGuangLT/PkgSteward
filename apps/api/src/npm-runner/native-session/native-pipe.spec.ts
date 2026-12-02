import { EventEmitter } from 'node:events';
import {
  createNamedPipeBridgeServer,
  createNamedPipeParentPort,
  generatePipeCredentials,
  type IPipeNet,
  type IPipeServer,
  type IPipeSocket,
} from '@/npm-runner/native-session/native-pipe';
import { NATIVE_LIMITS } from '@/npm-runner/native-session/native-protocol';

const identity = {
  jobId: '11111111-1111-4111-8111-111111111111',
  generation: 1,
};

function createMockPipeSocket() {
  const emitter = new EventEmitter();
  const written: string[] = [];
  let peer: ReturnType<typeof createMockPipeSocket> | null = null;
  const socket: IPipeSocket & {
    destroyed: boolean;
    written: string[];
    pair(other: ReturnType<typeof createMockPipeSocket>): void;
    emitConnect(): void;
    emitData(chunk: string): void;
  } = Object.assign(emitter, {
    destroyed: false,
    written,
    setEncoding: jest.fn(),
    write(chunk: string) {
      if (socket.destroyed) return false;
      written.push(chunk);
      if (peer && !peer.destroyed) {
        queueMicrotask(() => {
          if (peer && !peer.destroyed) peer.emitData(chunk);
        });
      }
      return true;
    },
    destroy() {
      if (socket.destroyed) return;
      socket.destroyed = true;
      emitter.emit('close', false);
      if (peer && !peer.destroyed) {
        const other = peer;
        peer = null;
        other.destroy();
      }
    },
    pair(other: ReturnType<typeof createMockPipeSocket>) {
      peer = other;
    },
    emitConnect() {
      emitter.emit('connect');
    },
    emitData(chunk: string) {
      emitter.emit('data', chunk);
    },
  });
  return socket;
}

function createMockNet() {
  let connectionHandler: ((socket: IPipeSocket) => void) | null = null;
  const servers: (IPipeServer & {
    accept(socket: IPipeSocket): void;
    closed: boolean;
  })[] = [];

  const netModule: IPipeNet = {
    createServer(listener) {
      connectionHandler = listener;
      const emitter = new EventEmitter();
      const server = Object.assign(emitter, {
        closed: false,
        listen: jest.fn((_path: string, cb?: () => void) => {
          queueMicrotask(() => {
            emitter.emit('listening');
            cb?.();
          });
        }),
        close: jest.fn((cb?: () => void) => {
          server.closed = true;
          cb?.();
        }),
        accept(socket: IPipeSocket) {
          connectionHandler?.(socket);
        },
      });
      servers.push(server);
      return server;
    },
    connect: jest.fn(() => {
      const client = createMockPipeSocket();
      const serverSide = createMockPipeSocket();
      client.pair(serverSide);
      serverSide.pair(client);
      queueMicrotask(() => {
        servers.at(-1)?.accept(serverSide);
        client.emitConnect();
      });
      return client;
    }),
  };
  return { netModule, servers };
}

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

describe('native-pipe transport', () => {
  it('generates distinct pipe paths and 256-bit hex tokens', () => {
    const a = generatePipeCredentials(identity);
    const b = generatePipeCredentials(identity);
    expect(a.pipePath).toMatch(
      /^\\\\\.\\pipe\\pkgsteward-native-11111111-1111-4111-8111-111111111111-1-[a-f0-9]{16}$/,
    );
    expect(a.token).toMatch(/^[a-f0-9]{64}$/);
    expect(a.pipePath).not.toBe(b.pipePath);
    expect(a.token).not.toBe(b.token);
  });

  it('authenticates bridge over NDJSON, delivers buffered frames in order, and supports bidirectional messaging', async () => {
    const { netModule, servers } = createMockNet();
    const creds = generatePipeCredentials(identity);
    const server = createNamedPipeBridgeServer({
      pipePath: creds.pipePath,
      token: creds.token,
      identity,
      netModule,
    });
    const onAuth = jest.fn();
    const onServerMsg = jest.fn();
    const onServerDisc = jest.fn();
    server.onAuthenticated(onAuth);
    server.onMessage(onServerMsg);
    server.onDisconnect(onServerDisc);
    await server.ready;

    const port = createNamedPipeParentPort({
      pipePath: creds.pipePath,
      token: creds.token,
      identity,
      pid: 2020,
      netModule,
    });
    const onClientMsg = jest.fn();
    const onClientDisc = jest.fn();
    port.onMessage(onClientMsg);
    port.onDisconnect(onClientDisc);

    // Buffered outbound frame sent synchronously before connect finishes
    port.send({ ...identity, type: 'bridge-ready', pid: 2020 });
    await flush();

    expect(servers[0].closed).toBe(true);
    expect(onAuth).toHaveBeenCalledWith(2020);
    expect(onServerMsg).toHaveBeenCalledWith({
      ...identity,
      type: 'bridge-ready',
      pid: 2020,
    });

    server.send({ ...identity, type: 'open-shell-go' });
    await flush();
    expect(onClientMsg).toHaveBeenCalledWith({
      ...identity,
      type: 'open-shell-go',
    });
    expect(onServerDisc).not.toHaveBeenCalled();
    expect(onClientDisc).not.toHaveBeenCalled();

    server.close();
    await flush();
    expect(onClientDisc).toHaveBeenCalledTimes(1);
  });

  it('rejects wrong token and destroys socket without authenticating', async () => {
    const { netModule, servers } = createMockNet();
    const creds = generatePipeCredentials(identity);
    const server = createNamedPipeBridgeServer({
      pipePath: creds.pipePath,
      token: creds.token,
      identity,
      netModule,
    });
    const onAuth = jest.fn();
    const onMsg = jest.fn();
    const onDisc = jest.fn();
    server.onAuthenticated(onAuth);
    server.onMessage(onMsg);
    server.onDisconnect(onDisc);
    await server.ready;

    const rogue = createMockPipeSocket();
    servers[0].accept(rogue);
    rogue.emitData(
      JSON.stringify({
        ...identity,
        type: 'bridge-auth',
        token: '0'.repeat(64),
        pid: 99,
      }) + '\n',
    );
    await flush();

    expect(rogue.destroyed).toBe(true);
    expect(onAuth).not.toHaveBeenCalled();
    expect(onMsg).not.toHaveBeenCalled();
    expect(onDisc).toHaveBeenCalledTimes(1);
  });

  it('destroys any second concurrent connection after first socket connects', async () => {
    const { netModule, servers } = createMockNet();
    const creds = generatePipeCredentials(identity);
    const server = createNamedPipeBridgeServer({
      pipePath: creds.pipePath,
      token: creds.token,
      identity,
      netModule,
    });
    await server.ready;

    const first = createMockPipeSocket();
    const second = createMockPipeSocket();
    servers[0].accept(first);
    servers[0].accept(second);

    expect(second.destroyed).toBe(true);
    expect(first.destroyed).toBe(false);
    server.close();
  });

  it('rejects oversized lines and malformed JSON', async () => {
    const { netModule, servers } = createMockNet();
    const creds = generatePipeCredentials(identity);
    const server = createNamedPipeBridgeServer({
      pipePath: creds.pipePath,
      token: creds.token,
      identity,
      netModule,
    });
    const onDisc = jest.fn();
    server.onDisconnect(onDisc);
    await server.ready;

    const oversized = createMockPipeSocket();
    servers[0].accept(oversized);
    oversized.emitData('x'.repeat(70 * 1024));
    expect(oversized.destroyed).toBe(true);
    expect(onDisc).toHaveBeenCalledTimes(1);

    const server2 = createNamedPipeBridgeServer({
      pipePath: creds.pipePath + '2',
      token: creds.token,
      identity,
      netModule,
    });
    const onDisc2 = jest.fn();
    server2.onDisconnect(onDisc2);
    await server2.ready;
    const client2 = createMockPipeSocket();
    servers[1].accept(client2);
    client2.emitData(
      JSON.stringify({
        ...identity,
        type: 'bridge-auth',
        token: creds.token,
        pid: 123,
      }) +
        '\n' +
        'y'.repeat(NATIVE_LIMITS.maxFrameBytes + 1) +
        '\n',
    );
    expect(client2.destroyed).toBe(true);
    expect(onDisc2).toHaveBeenCalledTimes(1);
  });

  it('closes server and fires disconnect when auth times out', async () => {
    const { netModule } = createMockNet();
    const creds = generatePipeCredentials(identity);
    let firedCallback: (() => void) | null = null;
    const server = createNamedPipeBridgeServer({
      pipePath: creds.pipePath,
      token: creds.token,
      identity,
      authTimeoutMs: 5000,
      netModule,
      setTimer: (cb) => {
        firedCallback = cb;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimer: jest.fn(),
    });
    const onDisc = jest.fn();
    server.onDisconnect(onDisc);
    await server.ready;

    expect(firedCallback).not.toBeNull();
    firedCallback!();
    expect(onDisc).toHaveBeenCalledTimes(1);
  });
});
