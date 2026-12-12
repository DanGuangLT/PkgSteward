import { AppException } from '@/common/exceptions/app.exception';
import { MutationGateService } from '@/core/mutation-gate/mutation-gate.service';

describe('MutationGateService', () => {
  it('starts idle and acquires a symbol token synchronously', () => {
    const gate = new MutationGateService();
    expect(gate.isBusy()).toBe(false);
    expect(typeof gate.tryEnter()).toBe('symbol');
    expect(gate.isBusy()).toBe(true);
  });

  it('refuses a second acquisition without releasing the current owner', () => {
    const gate = new MutationGateService();
    gate.tryEnter();
    expect(gate.tryEnter()).toBeNull();
    expect(gate.isBusy()).toBe(true);
  });

  it('ignores a foreign token', () => {
    const gate = new MutationGateService();
    gate.tryEnter();
    gate.leave(Symbol('foreign'));
    expect(gate.isBusy()).toBe(true);
    expect(gate.tryEnter()).toBeNull();
  });

  it('releases only the matching token and tolerates repeated release', () => {
    const gate = new MutationGateService();
    const token = gate.tryEnter()!;
    gate.leave(token);
    expect(gate.isBusy()).toBe(false);
    expect(() => gate.leave(token)).not.toThrow();
    expect(gate.isBusy()).toBe(false);
  });

  it('issues a fresh token so an old owner cannot release a new acquisition', () => {
    const gate = new MutationGateService();
    const first = gate.tryEnter()!;
    gate.leave(first);
    const second = gate.tryEnter()!;
    expect(typeof second).toBe('symbol');
    expect(second).not.toBe(first);
    gate.leave(first);
    expect(gate.isBusy()).toBe(true);
    gate.leave(second);
    expect(gate.isBusy()).toBe(false);
  });

  it('allows idle assertions before acquisition and after release', () => {
    const gate = new MutationGateService();
    expect(() => gate.assertIdle()).not.toThrow();
    const token = gate.tryEnter()!;
    gate.leave(token);
    expect(() => gate.assertIdle()).not.toThrow();
  });

  it('throws the documented conflict while held without releasing ownership', () => {
    const gate = new MutationGateService();
    gate.tryEnter();
    let thrown: unknown;
    try {
      gate.assertIdle();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AppException);
    expect(thrown).toMatchObject({
      statusCode: 409,
      code: 'CONFLICT',
      message: 'A file operation or command run is in progress',
    });
    expect(gate.isBusy()).toBe(true);
  });

  it('tracks concurrent reader leases without blocking assertIdle or tryEnter', () => {
    const gate = new MutationGateService();
    expect(gate.hasActiveReaders()).toBe(false);

    const read1 = gate.enterRead();
    expect(typeof read1).toBe('symbol');
    expect(gate.hasActiveReaders()).toBe(true);
    expect(gate.isBusy()).toBe(false);
    expect(() => gate.assertIdle()).not.toThrow();

    const read2 = gate.enterRead();
    expect(read2).not.toBe(read1);
    expect(gate.hasActiveReaders()).toBe(true);

    // tryEnter stays independent of active readers so mutators can distinguish RUNNING vs READERS_RUNNING.
    const writeToken = gate.tryEnter();
    expect(typeof writeToken).toBe('symbol');
    expect(gate.isBusy()).toBe(true);
    expect(gate.hasActiveReaders()).toBe(true);
    gate.leave(writeToken!);
    expect(gate.isBusy()).toBe(false);

    gate.leaveRead(Symbol('foreign-read'));
    expect(gate.hasActiveReaders()).toBe(true);

    gate.leaveRead(read1);
    expect(gate.hasActiveReaders()).toBe(true);

    gate.leaveRead(read2);
    expect(gate.hasActiveReaders()).toBe(false);

    expect(() => gate.leaveRead(read2)).not.toThrow();
    expect(gate.hasActiveReaders()).toBe(false);
  });
});
