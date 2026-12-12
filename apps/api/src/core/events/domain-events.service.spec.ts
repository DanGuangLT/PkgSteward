import { ConflictException } from '@/common/exceptions/app.exception';
import {
  DomainEventDispatchError,
  DomainEventsService,
} from '@/core/events/domain-events.service';

describe('DomainEventsService', () => {
  it('delivers typed payloads and supports idempotent unsubscribe with snapshot isolation', async () => {
    const events = new DomainEventsService();
    const received: string[] = [];
    let unsubFirst: () => void = () => undefined;

    unsubFirst = events.on('npm-runner.refresh-project', ({ path }) => {
      received.push(`first:${path}`);
      // Removing self during dispatch must not skip subsequent handlers in the snapshot.
      unsubFirst();
    });
    const unsubSecond = events.on('npm-runner.refresh-project', ({ path }) => {
      received.push(`second:${path}`);
    });

    await events.emitAsync('npm-runner.refresh-project', {
      path: 'D:\\TEST\\app',
    });
    expect(received).toEqual(['first:D:\\TEST\\app', 'second:D:\\TEST\\app']);

    received.length = 0;
    unsubFirst(); // Idempotent second unsubscribe
    await events.emitAsync('npm-runner.refresh-project', {
      path: 'D:\\TEST\\app2',
    });
    expect(received).toEqual(['second:D:\\TEST\\app2']);

    unsubSecond();
    const empty = await events.emitBestEffortAsync(
      'npm-runner.refresh-project',
      { path: 'D:\\TEST\\app3' },
    );
    expect(empty).toEqual({ handlerCount: 0, errors: [] });
  });

  it('emitAsync runs all handlers and preserves a single AppException verbatim', async () => {
    const events = new DomainEventsService();
    const conflict = new ConflictException('A scan is currently running');
    const second = jest.fn();

    events.on('settings.scan-scope-changed', async () => {
      await Promise.resolve();
      throw conflict;
    });
    events.on('settings.scan-scope-changed', second);

    await expect(
      events.emitAsync('settings.scan-scope-changed', {}),
    ).rejects.toBe(conflict);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('emitAsync throws DomainEventDispatchError when multiple handlers fail', async () => {
    const events = new DomainEventsService();
    const errA = new Error('first failure');
    const errB = new Error('second failure');

    events.on('package-managers.pin-mutated', () => Promise.reject(errA));
    events.on('package-managers.pin-mutated', () => {
      throw errB;
    });

    let caught: unknown;
    try {
      await events.emitAsync('package-managers.pin-mutated', {
        path: 'D:\\TEST\\app',
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(DomainEventDispatchError);
    expect((caught as DomainEventDispatchError).event).toBe(
      'package-managers.pin-mutated',
    );
    expect((caught as DomainEventDispatchError).errors).toEqual([errA, errB]);
  });

  it('emitBestEffortAsync runs all handlers and returns collected errors without throwing', async () => {
    const events = new DomainEventsService();
    const boom = new Error('handler boom');
    const third = jest.fn();

    events.on('file-ops.paths-deleted', () => {
      throw boom;
    });
    events.on('file-ops.paths-deleted', third);

    const result = await events.emitBestEffortAsync('file-ops.paths-deleted', {
      deletedPaths: ['D:\\TEST\\a'],
    });
    expect(result.handlerCount).toBe(2);
    expect(result.errors).toEqual([boom]);
    expect(third).toHaveBeenCalledWith({ deletedPaths: ['D:\\TEST\\a'] });
  });

  it('emitSync executes all synchronous handlers even when one throws and rethrows appropriately', () => {
    const events = new DomainEventsService();
    const second = jest.fn();
    const syncErr = new Error('sync fail');

    events.on('npm-runner.stale-analysis', () => {
      throw syncErr;
    });
    events.on('npm-runner.stale-analysis', second);

    expect(() =>
      events.emitSync('npm-runner.stale-analysis', {
        scope: 'project',
        path: 'D:\\TEST\\app',
      }),
    ).toThrow(syncErr);
    expect(second).toHaveBeenCalledWith({
      scope: 'project',
      path: 'D:\\TEST\\app',
    });

    const err2 = new Error('second sync fail');
    events.on('npm-runner.stale-analysis', () => {
      throw err2;
    });

    let caught: unknown;
    try {
      events.emitSync('npm-runner.stale-analysis', { scope: 'all' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DomainEventDispatchError);
    expect((caught as DomainEventDispatchError).errors).toEqual([
      syncErr,
      err2,
    ]);
  });
});
