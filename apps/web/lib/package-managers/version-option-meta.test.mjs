import { test } from "node:test"
import assert from "node:assert/strict"
import {
  collectVersionTags,
  resolveProjectVersionContext,
  getVersionOptionMeta,
} from "./version-option-meta.ts"

const rows = Object.freeze([
  { version: "12.28.0", deprecated: false, supported: true, reason: null },
  { version: "12.26.0", deprecated: false, supported: true, reason: null },
  { version: "12.21.0", deprecated: false, supported: true, reason: null },
])

function makeContext(overrides = {}) {
  return {
    path: "D:\\Coding\\app",
    projectName: "app",
    scanId: "scan-1",
    asOf: "2026-12-08T10:00:00.000Z",
    rawPin: "pnpm@12.21.0",
    rawPinTruncated: false,
    pinState: "parsed",
    parsedPin: { manager: "pnpm", version: "12.21.0", hash: null },
    pinReason: null,
    installed: [
      { manager: "npm", version: "11.17.0", toolPath: null, status: "available", reason: null },
      { manager: "pnpm", version: "12.26.0", toolPath: null, status: "available", reason: null },
    ],
    lockManagers: ["pnpm"],
    workspace: { kind: "standalone", root: null },
    devEnginesPresent: false,
    reason: null,
    warnings: [],
    ...overrides,
  }
}

test("collectVersionTags gathers all dist-tags for the same version without overwriting", () => {
  const tagsByVersion = collectVersionTags({
    "next-12": "12.28.0",
    latest: "12.26.0",
    stable: "12.26.0",
  })

  assert.deepEqual(tagsByVersion.get("12.28.0"), ["next-12"])
  assert.deepEqual(tagsByVersion.get("12.26.0"), ["latest", "stable"])
  assert.equal(tagsByVersion.get("12.21.0"), undefined)
})

test("resolveProjectVersionContext handles matching manager in list vs outside list, other manager, unpinned, and installed version", () => {
  const inList = resolveProjectVersionContext(makeContext(), "pnpm", rows)
  assert.deepEqual(inList, {
    pinnedVersion: "12.21.0",
    pinnedInCatalog: true,
    pinnedOtherManager: null,
    installedVersion: "12.26.0",
    installedInCatalog: true,
  })

  const outsideList = resolveProjectVersionContext(
    makeContext({
      rawPin: "pnpm@10.30.0",
      parsedPin: { manager: "pnpm", version: "10.30.0", hash: null },
    }),
    "pnpm",
    rows,
  )
  assert.deepEqual(outsideList, {
    pinnedVersion: "10.30.0",
    pinnedInCatalog: false,
    pinnedOtherManager: null,
    installedVersion: "12.26.0",
    installedInCatalog: true,
  })

  const otherManager = resolveProjectVersionContext(
    makeContext({
      rawPin: "npm@11.17.0",
      parsedPin: { manager: "npm", version: "11.17.0", hash: null },
    }),
    "pnpm",
    rows,
  )
  assert.deepEqual(otherManager, {
    pinnedVersion: null,
    pinnedInCatalog: false,
    pinnedOtherManager: { manager: "npm", version: "11.17.0" },
    installedVersion: "12.26.0",
    installedInCatalog: true,
  })

  const unpinned = resolveProjectVersionContext(
    makeContext({
      rawPin: null,
      pinState: "missing",
      parsedPin: null,
    }),
    "pnpm",
    rows,
  )
  assert.deepEqual(unpinned, {
    pinnedVersion: null,
    pinnedInCatalog: false,
    pinnedOtherManager: null,
    installedVersion: "12.26.0",
    installedInCatalog: true,
  })
})

test("getVersionOptionMeta combines current pin, installed tool, and registry tags cleanly", () => {
  const tagsByVersion = collectVersionTags({
    latest: "12.26.0",
    stable: "12.26.0",
  })

  assert.deepEqual(getVersionOptionMeta("12.21.0", tagsByVersion, "12.21.0", "12.26.0"), {
    tags: [],
    isCurrentPin: true,
    isInstalled: false,
  })

  assert.deepEqual(getVersionOptionMeta("12.26.0", tagsByVersion, "12.26.0", "12.26.0"), {
    tags: ["latest", "stable"],
    isCurrentPin: true,
    isInstalled: true,
  })

  assert.deepEqual(getVersionOptionMeta("12.28.0", tagsByVersion, "12.21.0", "12.26.0"), {
    tags: [],
    isCurrentPin: false,
    isInstalled: false,
  })
})
