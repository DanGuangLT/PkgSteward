import { test } from "node:test"
import assert from "node:assert/strict"
import {
  globalOutdatedItemKey,
  indexGlobalOutdatedItems,
  isGlobalKpiFilterActive,
  toggleGlobalKpiStatuses,
} from "./global-outdated.ts"

// TEST data; pure frontend global-packages state helpers.
test("indexGlobalOutdatedItems keys outdated entries by manager and package name", () => {
  const map = indexGlobalOutdatedItems([
    { manager: "npm", name: "typescript", currentVersion: "5.7.0", latestVersion: "5.8.3", behindLatest: true, deprecated: false, warning: null },
    { manager: "pnpm", name: "typescript", currentVersion: "5.8.3", latestVersion: "5.8.3", behindLatest: false, deprecated: false, warning: null },
  ])
  assert.equal(map.size, 2)
  assert.equal(map.get(globalOutdatedItemKey("npm", "typescript"))?.behindLatest, true)
  assert.equal(map.get(globalOutdatedItemKey("pnpm", "typescript"))?.behindLatest, false)
})

test("KPI filter toggles status arrays cleanly between all, manageable, and guarded", () => {
  assert.equal(isGlobalKpiFilterActive([], "all"), true)
  assert.equal(isGlobalKpiFilterActive([], "manageable"), false)
  assert.equal(isGlobalKpiFilterActive([], "guarded"), false)

  const onlyManageable = toggleGlobalKpiStatuses([], "manageable")
  assert.deepEqual(onlyManageable, ["manageable"])
  assert.equal(isGlobalKpiFilterActive(onlyManageable, "manageable"), true)
  assert.deepEqual(toggleGlobalKpiStatuses(onlyManageable, "manageable"), [])

  const onlyGuarded = toggleGlobalKpiStatuses([], "guarded")
  assert.deepEqual(onlyGuarded, ["protected", "linked", "invalid"])
  assert.equal(isGlobalKpiFilterActive(onlyGuarded, "guarded"), true)
  assert.deepEqual(toggleGlobalKpiStatuses(onlyGuarded, "guarded"), [])

  assert.deepEqual(toggleGlobalKpiStatuses(onlyGuarded, "all"), [])
})
