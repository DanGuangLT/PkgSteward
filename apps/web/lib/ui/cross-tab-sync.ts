import { MUTATION_REASONS, type MutationReason, type StorageLike } from "./navigation-store.ts"

export const CROSS_TAB_CHANNEL_NAME = "pkgsteward-sync"
export const CROSS_TAB_STORAGE_KEY = "pkgsteward:sync-ping"
export const CROSS_TAB_PAYLOAD_VERSION = 1
export const DEFAULT_MAX_SEEN_KEYS = 256
export const DEFAULT_FOCUS_REFRESH_MIN_INTERVAL_MS = 5_000

const VALID_REASONS = new Set<string>(MUTATION_REASONS)

export interface CrossTabSyncPayload {
  version: typeof CROSS_TAB_PAYLOAD_VERSION
  tabId: string
  reason: MutationReason
  seq: number
  timestamp: number
}

export interface BroadcastChannelLike {
  onmessage: ((event: { data: unknown }) => void) | null
  postMessage(message: unknown): void
  close(): void
}

export interface StorageEventLike {
  key: string | null
  newValue: string | null
}

export interface WindowSyncTarget {
  addEventListener(type: "storage", listener: (event: StorageEventLike) => void): void
  removeEventListener(type: "storage", listener: (event: StorageEventLike) => void): void
}

export interface CrossTabSyncOptions {
  channelName?: string
  storageKey?: string
  tabId?: string
  maxSeenKeys?: number
  now?: () => number
  onRemoteMutation: (reason: MutationReason) => void
  createBroadcastChannel?: ((name: string) => BroadcastChannelLike | null) | null
  storage?: Pick<StorageLike, "setItem"> | null
  windowTarget?: WindowSyncTarget | null
}

export interface CrossTabSync {
  publish(reason: MutationReason): void
  dispose(): void
}

export interface FocusRefreshTriggerInput {
  enabled: boolean
  visible: boolean
  busy?: boolean
  now: number
}

export interface FocusRefreshGuard {
  tryTrigger(input: FocusRefreshTriggerInput): boolean
  reset(): void
}

let fallbackTabSequence = 0

function createTabId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID()
  }
  fallbackTabSequence += 1
  return `tab-${Date.now().toString(36)}-${fallbackTabSequence}-${Math.random().toString(36).slice(2, 8)}`
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isMutationReason(value: unknown): value is MutationReason {
  return typeof value === "string" && VALID_REASONS.has(value)
}

function parseSyncPayload(raw: unknown): CrossTabSyncPayload | null {
  if (!isPlainObject(raw)) return null
  if (raw.version !== CROSS_TAB_PAYLOAD_VERSION) return null
  if (typeof raw.tabId !== "string" || raw.tabId.trim().length === 0 || raw.tabId.length > 128) {
    return null
  }
  if (!isMutationReason(raw.reason)) return null
  if (typeof raw.seq !== "number" || !Number.isInteger(raw.seq) || raw.seq <= 0) {
    return null
  }
  if (
    "timestamp" in raw
    && (typeof raw.timestamp !== "number" || !Number.isFinite(raw.timestamp))
  ) {
    return null
  }
  return {
    version: CROSS_TAB_PAYLOAD_VERSION,
    tabId: raw.tabId,
    reason: raw.reason,
    seq: raw.seq,
    timestamp: typeof raw.timestamp === "number" ? raw.timestamp : 0,
  }
}

function resolveBrowserChannel(channelName: string): BroadcastChannel | null {
  try {
    return typeof BroadcastChannel === "function" ? new BroadcastChannel(channelName) : null
  } catch {
    return null
  }
}

function resolveBrowserLocalStorage(): Pick<StorageLike, "setItem"> | null {
  try {
    return typeof window !== "undefined" && window.localStorage ? window.localStorage : null
  } catch {
    return null
  }
}

function resolveBrowserWindow(): WindowSyncTarget | null {
  return typeof window !== "undefined" ? window : null
}

/**
 * Coordinates mutation invalidation pings across browser tabs using BroadcastChannel
 * with a localStorage storage-event fallback and bounded `(tabId, seq)` deduplication.
 */
export function createCrossTabSync(options: CrossTabSyncOptions): CrossTabSync {
  const channelName = options.channelName ?? CROSS_TAB_CHANNEL_NAME
  const storageKey = options.storageKey ?? CROSS_TAB_STORAGE_KEY
  const tabId = options.tabId ?? createTabId()
  const maxSeenKeys = Math.max(1, options.maxSeenKeys ?? DEFAULT_MAX_SEEN_KEYS)
  const now = options.now ?? (() => Date.now())

  let seq = 0
  let disposed = false
  const seenKeys = new Set<string>()

  const channel: BroadcastChannel | BroadcastChannelLike | null =
    options.createBroadcastChannel === undefined
      ? resolveBrowserChannel(channelName)
      : options.createBroadcastChannel === null
        ? null
        : (() => {
            try {
              return options.createBroadcastChannel(channelName)
            } catch {
              return null
            }
          })()

  const storage: Pick<StorageLike, "setItem"> | null =
    options.storage === undefined ? resolveBrowserLocalStorage() : options.storage

  const windowTarget: WindowSyncTarget | null =
    options.windowTarget === undefined ? resolveBrowserWindow() : options.windowTarget

  function handleIncoming(raw: unknown): void {
    if (disposed) return
    const payload = parseSyncPayload(raw)
    if (!payload || payload.tabId === tabId) return

    const dedupeKey = `${payload.tabId}\0${payload.seq}`
    if (seenKeys.has(dedupeKey)) return
    seenKeys.add(dedupeKey)
    while (seenKeys.size > maxSeenKeys) {
      const oldest = seenKeys.values().next().value
      if (oldest === undefined) break
      seenKeys.delete(oldest)
    }

    options.onRemoteMutation(payload.reason)
  }

  const onChannelMessage = (event: { data: unknown }) => {
    handleIncoming(event?.data)
  }

  const onStorage = (event: StorageEventLike) => {
    if (event.key !== storageKey || typeof event.newValue !== "string" || event.newValue.length === 0) {
      return
    }
    try {
      const parsed: unknown = JSON.parse(event.newValue)
      handleIncoming(parsed)
    } catch {
      // Ignore malformed JSON from external writers.
    }
  }

  if (channel) {
    channel.onmessage = onChannelMessage
  }
  windowTarget?.addEventListener("storage", onStorage)

  function publish(reason: MutationReason): void {
    if (disposed || !isMutationReason(reason)) return
    seq += 1
    const payload: CrossTabSyncPayload = {
      version: CROSS_TAB_PAYLOAD_VERSION,
      tabId,
      reason,
      seq,
      timestamp: now(),
    }

    if (channel) {
      try {
        channel.postMessage(payload)
      } catch {
        // Channel may be closed in background/restricted environments; storage fallback remains.
      }
    }

    if (storage) {
      try {
        storage.setItem(storageKey, JSON.stringify(payload))
      } catch {
        // Private mode or full quota must not fail the mutation flow.
      }
    }
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    if (channel) {
      channel.onmessage = null
      try {
        channel.close()
      } catch {
        // Ignore close failures on torn-down channels.
      }
    }
    windowTarget?.removeEventListener("storage", onStorage)
    seenKeys.clear()
  }

  return { publish, dispose }
}

/**
 * Throttles focus/visibility refresh triggers while guarding on user preference,
 * document visibility, and active busy state.
 */
export function createFocusRefreshGuard(
  minIntervalMs = DEFAULT_FOCUS_REFRESH_MIN_INTERVAL_MS,
): FocusRefreshGuard {
  const interval = Math.max(0, minIntervalMs)
  let lastTriggeredAt: number | null = null

  function tryTrigger({ enabled, visible, busy = false, now }: FocusRefreshTriggerInput): boolean {
    if (enabled !== true || visible !== true || Boolean(busy)) {
      return false
    }
    if (!Number.isFinite(now)) return false
    if (lastTriggeredAt !== null && now - lastTriggeredAt < interval) {
      return false
    }
    lastTriggeredAt = now
    return true
  }

  function reset(): void {
    lastTriggeredAt = null
  }

  return { tryTrigger, reset }
}
