import { test } from "node:test"
import assert from "node:assert/strict"
import { createBeforeUnloadRegistry, shouldBlockBeforeUnload } from "./before-unload-guard.ts"

test("shouldBlockBeforeUnload enables confirmation only when preference is true and at least one guard is active", () => {
  assert.equal(shouldBlockBeforeUnload(false, 0), false)
  assert.equal(shouldBlockBeforeUnload(false, 2), false)
  assert.equal(shouldBlockBeforeUnload(true, 0), false)
  assert.equal(shouldBlockBeforeUnload(true, 1), true)
  assert.equal(shouldBlockBeforeUnload(true, 3), true)
})

test("createBeforeUnloadRegistry reference-counts active guards, notifies subscribers, and makes release idempotent", () => {
  const registry = createBeforeUnloadRegistry()
  const counts = []
  const unsubscribe = registry.subscribe(() => {
    counts.push(registry.getActiveCount())
  })

  assert.equal(registry.getActiveCount(), 0)
  assert.equal(registry.hasActiveGuards(), false)

  const releaseA = registry.acquire()
  const releaseB = registry.acquire()
  assert.equal(registry.getActiveCount(), 2)
  assert.equal(registry.hasActiveGuards(), true)

  releaseA()
  releaseA() // idempotent second call must not double-decrement
  assert.equal(registry.getActiveCount(), 1)
  assert.equal(registry.hasActiveGuards(), true)

  releaseB()
  assert.equal(registry.getActiveCount(), 0)
  assert.equal(registry.hasActiveGuards(), false)

  unsubscribe()
  const releaseC = registry.acquire()
  releaseC()

  assert.deepEqual(counts, [1, 2, 1, 0])
})
