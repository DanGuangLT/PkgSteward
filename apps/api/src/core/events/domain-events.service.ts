import { Injectable } from '@nestjs/common';
import type {
  DomainEventHandler,
  DomainEventMap,
  DomainEventName,
  IDomainEventDispatchResult,
} from '@/core/events/domain-events.types';

/** Aggregates listener failures when more than one domain event handler throws. */
export class DomainEventDispatchError extends Error {
  readonly event: DomainEventName;
  readonly errors: readonly unknown[];

  constructor(event: DomainEventName, errors: readonly unknown[]) {
    super(
      `Multiple handlers (${errors.length}) failed for domain event "${event}"`,
    );
    this.name = 'DomainEventDispatchError';
    this.event = event;
    this.errors = errors;
  }
}

@Injectable()
export class DomainEventsService {
  private readonly listeners = new Map<
    DomainEventName,
    Set<(payload: never) => void | Promise<void>>
  >();

  on<K extends DomainEventName>(
    event: K,
    handler: DomainEventHandler<K>,
  ): () => void {
    let bucket = this.listeners.get(event);
    if (!bucket) {
      bucket = new Set();
      this.listeners.set(event, bucket);
    }
    const stored = handler as (payload: never) => void | Promise<void>;
    bucket.add(stored);

    return () => {
      const current = this.listeners.get(event);
      if (!current) return;
      current.delete(stored);
      if (current.size === 0) {
        this.listeners.delete(event);
      }
    };
  }

  async emitBestEffortAsync<K extends DomainEventName>(
    event: K,
    payload: DomainEventMap[K],
  ): Promise<IDomainEventDispatchResult> {
    const handlers = [...(this.listeners.get(event) ?? [])];
    if (handlers.length === 0) {
      return { handlerCount: 0, errors: [] };
    }
    const settled = await Promise.allSettled(
      handlers.map((handler) =>
        Promise.resolve().then(() => handler(payload as never)),
      ),
    );
    const errors: unknown[] = [];
    for (const outcome of settled) {
      if (outcome.status === 'rejected') {
        errors.push(outcome.reason);
      }
    }
    return { handlerCount: handlers.length, errors };
  }

  async emitAsync<K extends DomainEventName>(
    event: K,
    payload: DomainEventMap[K],
  ): Promise<void> {
    const { errors } = await this.emitBestEffortAsync(event, payload);
    if (errors.length === 1) {
      throw errors[0];
    }
    if (errors.length > 1) {
      throw new DomainEventDispatchError(event, errors);
    }
  }

  emitSync<K extends DomainEventName>(
    event: K,
    payload: DomainEventMap[K],
  ): void {
    const handlers = [...(this.listeners.get(event) ?? [])];
    if (handlers.length === 0) return;
    const errors: unknown[] = [];
    for (const handler of handlers) {
      try {
        void handler(payload as never);
      } catch (error: unknown) {
        errors.push(error);
      }
    }
    if (errors.length === 1) {
      throw errors[0];
    }
    if (errors.length > 1) {
      throw new DomainEventDispatchError(event, errors);
    }
  }
}
