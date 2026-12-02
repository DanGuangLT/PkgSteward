import { test } from "node:test"
import assert from "node:assert/strict"

import {
  CROSS_TAB_CHANNEL_NAME,
  CROSS_TAB_STORAGE_KEY,
  createCrossTabSync,
  createFocusRefreshGuard,
} from "./cross-tab-sync.ts"

function createMockBroadcastChannelFactory() {
  const channels = new Map()
  return {
    channels,
    create(name) {
      const channel = {
        name,
        onmessage: null,
        closed: false,
        posted: [],
        postMessage(message) {
          channel.posted.push(message)
        },
        close() {
          channel.closed = true
        },
      }
      channels.set(name, channel)
      return channel
    },
  }
}

function createMockWindow() {
  const listeners = new Map()
  return {
    listeners,
    addEventListener(type, listener) {
      let set = listeners.get(type)
      if (!set) {
        set = new Set()
        listeners.set(type, set)
      }
      set.add(listener)
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener)
    },
    dispatchStorage(event) {
      for (const listener of listeners.get("storage") ?? []) {
        listener(event)
      }
    },
  }
}

function createMockStorage() {
  const map = new Map()
  return {
    map,
    setItem(key, value) {
      map.set(key, value)
    },
  }
}

test("createCrossTabSync publishes valid envelope to BroadcastChannel and localStorage with incrementing seq", () => {
  const bcFactory = createMockBroadcastChannelFactory()
  const storage = createMockStorage()
  const win = createMockWindow()
  let clock = 1_700_000_000_000

  const sync = createCrossTabSync({
    tabId: "tab-a",
    now: () => ++clock,
    createBroadcastChannel: (name) => bcFactory.create(name),
    storage,
    windowTarget: win,
    onRemoteMutation: () => {},
  })

  sync.publish("scan")
  sync.publish("settings")

  const channel = bcFactory.channels.get(CROSS_TAB_CHANNEL_NAME)
  assert.ok(channel)
  assert.equal(channel.posted.length, 2)
  assert.deepEqual(channel.posted[0], {
    version: 1,
    tabId: "tab-a",
    reason: "scan",
    seq: 1,
    timestamp: 1_700_000_000_001,
  })
  assert.deepEqual(channel.posted[1], {
    version: 1,
    tabId: "tab-a",
    reason: "settings",
    seq: 2,
    timestamp: 1_700_000_000_002,
  })

  const stored = JSON.parse(storage.map.get(CROSS_TAB_STORAGE_KEY))
  assert.deepEqual(stored, channel.posted[1])
  sync.dispose()
})

test("createCrossTabSync deduplicates (tabId, seq) across BroadcastChannel and storage and ignores self-tab", () => {
  const bcFactory = createMockBroadcastChannelFactory()
  const storage = createMockStorage()
  const win = createMockWindow()
  const received = []

  const sync = createCrossTabSync({
    tabId: "tab-local",
    channelName: "custom-channel",
    storageKey: "custom:ping",
    createBroadcastChannel: (name) => bcFactory.create(name),
    storage,
    windowTarget: win,
    onRemoteMutation: (reason) => received.push(reason),
  })

  const channel = bcFactory.channels.get("custom-channel")
  assert.ok(channel)

  // Self-tab messages on both transports must be ignored.
  const selfPayload = { version: 1, tabId: "tab-local", reason: "scan", seq: 1, timestamp: 10 }
  channel.onmessage?.({ data: selfPayload })
  win.dispatchStorage({ key: "custom:ping", newValue: JSON.stringify(selfPayload) })
  assert.deepEqual(received, [])

  // Remote dual delivery (BroadcastChannel then storage) fires once.
  const remote1 = { version: 1, tabId: "tab-remote", reason: "file-ops", seq: 1, timestamp: 20 }
  channel.onmessage?.({ data: remote1 })
  win.dispatchStorage({ key: "custom:ping", newValue: JSON.stringify(remote1) })
  assert.deepEqual(received, ["file-ops"])

  // Reverse order (storage then BroadcastChannel) also fires once.
  const remote2 = { version: 1, tabId: "tab-remote", reason: "runner", seq: 2, timestamp: 30 }
  win.dispatchStorage({ key: "custom:ping", newValue: JSON.stringify(remote2) })
  channel.onmessage?.({ data: remote2 })
  assert.deepEqual(received, ["file-ops", "runner"])

  // Unrelated storage key is ignored.
  win.dispatchStorage({ key: "other:key", newValue: JSON.stringify({ ...remote2, seq: 3 }) })
  assert.deepEqual(received, ["file-ops", "runner"])

  sync.dispose()
})

test("createCrossTabSync rejects malformed payloads and bounds seen deduplication keys", () => {
  const bcFactory = createMockBroadcastChannelFactory()
  const win = createMockWindow()
  const received = []

  const sync = createCrossTabSync({
    tabId: "tab-a",
    maxSeenKeys: 2,
    createBroadcastChannel: (name) => bcFactory.create(name),
    storage: createMockStorage(),
    windowTarget: win,
    onRemoteMutation: (reason) => received.push(reason),
  })

  const channel = bcFactory.channels.get(CROSS_TAB_CHANNEL_NAME)

  const invalidMessages = [
    null,
    "not-an-object",
    [],
    { version: 2, tabId: "tab-b", reason: "scan", seq: 1, timestamp: 1 },
    { version: 1, tabId: "", reason: "scan", seq: 1, timestamp: 1 },
    { version: 1, tabId: "tab-b", reason: "", seq: 1, timestamp: 1 },
    { version: 1, tabId: "tab-b", reason: "unknown-reason", seq: 1, timestamp: 1 },
    { version: 1, tabId: "tab-b", reason: "scan", seq: 0, timestamp: 1 },
    { version: 1, tabId: "tab-b", reason: "scan", seq: -3, timestamp: 1 },
    { version: 1, tabId: "tab-b", reason: "scan", seq: 1.5, timestamp: 1 },
    { version: 1, tabId: "tab-b", reason: "scan", seq: "1", timestamp: 1 },
    { version: 1, tabId: "tab-b", reason: "scan", seq: 1, timestamp: Number.NaN },
  ]
  for (const bad of invalidMessages) {
    channel.onmessage?.({ data: bad })
  }
  win.dispatchStorage({ key: CROSS_TAB_STORAGE_KEY, newValue: "{corrupt-json" })
  win.dispatchStorage({ key: CROSS_TAB_STORAGE_KEY, newValue: null })
  assert.deepEqual(received, [])

  // Bounded dedupe set (maxSeenKeys = 2): seq 1 evicted after seq 2 and seq 3 arrive.
  channel.onmessage?.({ data: { version: 1, tabId: "tab-b", reason: "scan", seq: 1, timestamp: 1 } })
  channel.onmessage?.({ data: { version: 1, tabId: "tab-b", reason: "runner", seq: 2, timestamp: 2 } })
  channel.onmessage?.({ data: { version: 1, tabId: "tab-b", reason: "manual", seq: 3, timestamp: 3 } })
  // seq 3 is still cached -> deduplicated.
  channel.onmessage?.({ data: { version: 1, tabId: "tab-b", reason: "manual", seq: 3, timestamp: 3 } })
  // seq 1 was evicted -> accepted again if replayed after > maxSeenKeys messages.
  channel.onmessage?.({ data: { version: 1, tabId: "tab-b", reason: "scan", seq: 1, timestamp: 4 } })

  assert.deepEqual(received, ["scan", "runner", "manual", "scan"])
  sync.dispose()
})

test("createCrossTabSync tolerates storage/channel errors and stops on dispose", () => {
  const win = createMockWindow()
  const received = []
  const brokenChannel = {
    onmessage: null,
    postMessage() {
      throw new Error("ChannelClosed")
    },
    close() {
      throw new Error("CloseFailed")
    },
  }
  const throwingStorage = {
    setItem() {
      throw new Error("QuotaExceededError")
    },
  }

  const sync = createCrossTabSync({
    tabId: "tab-a",
    createBroadcastChannel: () => brokenChannel,
    storage: throwingStorage,
    windowTarget: win,
    onRemoteMutation: (reason) => received.push(reason),
  })

  assert.doesNotThrow(() => sync.publish("global-packages"))

  win.dispatchStorage({
    key: CROSS_TAB_STORAGE_KEY,
    newValue: JSON.stringify({ version: 1, tabId: "tab-b", reason: "package-manager", seq: 1, timestamp: 1 }),
  })
  assert.deepEqual(received, ["package-manager"])

  assert.doesNotThrow(() => sync.dispose())
  assert.equal(brokenChannel.onmessage, null)
  assert.equal(win.listeners.get("storage")?.size ?? 0, 0)

  // Events or publish calls after dispose are ignored.
  assert.doesNotThrow(() => sync.publish("scan"))
  brokenChannel.onmessage?.({
    data: { version: 1, tabId: "tab-b", reason: "scan", seq: 2, timestamp: 2 },
  })
  win.dispatchStorage({
    key: CROSS_TAB_STORAGE_KEY,
    newValue: JSON.stringify({ version: 1, tabId: "tab-b", reason: "scan", seq: 2, timestamp: 2 }),
  })
  assert.deepEqual(received, ["package-manager"])
})

test("createFocusRefreshGuard enforces enabled, visible, busy, interval throttling, and reset", () => {
  const guard = createFocusRefreshGuard(5_000)

  // Disabled / hidden / busy must return false and not consume initial trigger slot.
  assert.equal(guard.tryTrigger({ enabled: false, visible: true, busy: false, now: 100 }), false)
  assert.equal(guard.tryTrigger({ enabled: true, visible: false, busy: false, now: 200 }), false)
  assert.equal(guard.tryTrigger({ enabled: true, visible: true, busy: true, now: 300 }), false)

  // First valid call returns true immediately.
  assert.equal(guard.tryTrigger({ enabled: true, visible: true, busy: false, now: 1_000 }), true)

  // Within minIntervalMs -> false.
  assert.equal(guard.tryTrigger({ enabled: true, visible: true, busy: false, now: 5_999 }), false)

  // Exact boundary (now - last >= minIntervalMs) -> true.
  assert.equal(guard.tryTrigger({ enabled: true, visible: true, busy: false, now: 6_000 }), true)

  // Blocked while busy doesn't advance lastTriggeredAt, but within interval stays false.
  assert.equal(guard.tryTrigger({ enabled: true, visible: true, busy: true, now: 12_000 }), false)
  assert.equal(guard.tryTrigger({ enabled: true, visible: true, busy: false, now: 12_000 }), true)

  // Reset allows immediate trigger even before minIntervalMs elapses.
  guard.reset()
  assert.equal(guard.tryTrigger({ enabled: true, visible: true, busy: false, now: 12_001 }), true)
})
