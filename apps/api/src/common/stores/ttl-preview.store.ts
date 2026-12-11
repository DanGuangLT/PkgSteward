export interface IExpiringEntry {
  expiresAtMs: number;
}

export class TtlPreviewStore<T extends IExpiringEntry> {
  private readonly entries = new Map<string, T>();

  constructor(
    private readonly maxEntries: number,
    private readonly now: () => number = Date.now,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  set(id: string, entry: T): void {
    this.prune();
    if (this.entries.has(id)) {
      this.entries.delete(id);
    }
    this.entries.set(id, entry);
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
  }

  get(id: string): T | undefined {
    const entry = this.entries.get(id);
    if (!entry) return undefined;
    if (entry.expiresAtMs <= this.now()) {
      this.entries.delete(id);
      return undefined;
    }
    return entry;
  }

  peekExpired(id: string): 'missing' | 'expired' | T {
    const entry = this.entries.get(id);
    if (!entry) return 'missing';
    if (entry.expiresAtMs <= this.now()) {
      this.entries.delete(id);
      return 'expired';
    }
    return entry;
  }

  delete(id: string): boolean {
    return this.entries.delete(id);
  }

  clear(): void {
    this.entries.clear();
  }

  prune(): void {
    const currentMs = this.now();
    for (const [id, entry] of this.entries) {
      if (entry.expiresAtMs <= currentMs) {
        this.entries.delete(id);
      }
    }
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
  }

  values(): IterableIterator<T> {
    return this.entries.values();
  }
}
