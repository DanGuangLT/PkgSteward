import { TtlPreviewStore } from '@/common/stores/ttl-preview.store';

describe('TtlPreviewStore', () => {
  it('expires entries at or after expiresAtMs', () => {
    let nowMs = 1_000;
    const store = new TtlPreviewStore<{
      previewId: string;
      expiresAtMs: number;
    }>(5, () => nowMs);
    store.set('p1', { previewId: 'p1', expiresAtMs: 2_000 });
    expect(store.get('p1')).toEqual({ previewId: 'p1', expiresAtMs: 2_000 });

    nowMs = 2_000;
    expect(store.peekExpired('p1')).toBe('expired');
    expect(store.size).toBe(0);
    expect(store.peekExpired('p1')).toBe('missing');
  });

  it('evicts the oldest entries beyond maxEntries', () => {
    const store = new TtlPreviewStore<{
      previewId: string;
      expiresAtMs: number;
    }>(2, () => 0);
    store.set('p1', { previewId: 'p1', expiresAtMs: 1_000 });
    store.set('p2', { previewId: 'p2', expiresAtMs: 1_000 });
    store.set('p3', { previewId: 'p3', expiresAtMs: 1_000 });

    expect(store.size).toBe(2);
    expect(store.get('p1')).toBeUndefined();
    expect(store.get('p2')).toBeDefined();
    expect(store.get('p3')).toBeDefined();
  });
});
