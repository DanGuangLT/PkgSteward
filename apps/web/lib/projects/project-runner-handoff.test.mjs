import assert from "node:assert/strict"
import test from "node:test"
import {
  advisorySeverityBadgeVariant,
  canUpgradeDependency,
  formatScriptCopyCommand,
  resolveProjectPackageMutationBlock,
  selectOutdatedBatchNames,
} from "./project-runner-handoff.ts"

test("advisorySeverityBadgeVariant maps every severity level to semantic badge variants", () => {
  assert.equal(advisorySeverityBadgeVariant("critical"), "destructive")
  assert.equal(advisorySeverityBadgeVariant("high"), "destructive")
  assert.equal(advisorySeverityBadgeVariant("moderate"), "warning")
  assert.equal(advisorySeverityBadgeVariant("low"), "secondary")
  assert.equal(advisorySeverityBadgeVariant("info"), "secondary")
  assert.equal(advisorySeverityBadgeVariant("unknown"), "outline")
})

test("canUpgradeDependency allows dependencies, devDependencies, and optionalDependencies while excluding peer-only", () => {
  assert.equal(
    canUpgradeDependency({ name: "a", declarations: [{ group: "dependencies", spec: "^1.0.0" }], lockedVersions: [] }),
    true,
  )
  assert.equal(
    canUpgradeDependency({ name: "b", declarations: [{ group: "devDependencies", spec: "^1.0.0" }], lockedVersions: [] }),
    true,
  )
  assert.equal(
    canUpgradeDependency({ name: "c", declarations: [{ group: "peerDependencies", spec: "^1.0.0" }], lockedVersions: [] }),
    false,
  )
  assert.equal(
    canUpgradeDependency({
      name: "d",
      declarations: [{ group: "peerDependencies", spec: "^1.0.0" }, { group: "devDependencies", spec: "^1.0.0" }],
      lockedVersions: [],
    }),
    true,
  )
})

test("formatScriptCopyCommand formats clean manager commands for scripts", () => {
  assert.equal(formatScriptCopyCommand("pnpm", "test:e2e"), "pnpm run test:e2e")
  assert.equal(formatScriptCopyCommand("yarn", "build"), "yarn build")
  assert.equal(formatScriptCopyCommand("npm", "dev"), "npm run dev")
  assert.equal(formatScriptCopyCommand("unknown", "lint"), "npm run lint")
})

test("resolveProjectPackageMutationBlock gates mutations when runner is busy or unavailable", () => {
  const ready = { available: true, reason: null, nativeConsoleAvailable: true }
  assert.equal(resolveProjectPackageMutationBlock(ready, null, false), null)
  assert.equal(resolveProjectPackageMutationBlock(ready, null, true), "RUNNING")
  assert.equal(resolveProjectPackageMutationBlock(null, "BACKEND_UNAVAILABLE", false), "BACKEND_UNAVAILABLE")
  assert.equal(resolveProjectPackageMutationBlock({ available: false, reason: "UNSUPPORTED_MANAGER" }, null, false), "UNSUPPORTED_MANAGER")
  assert.equal(resolveProjectPackageMutationBlock({ ...ready, nativeConsoleAvailable: false }, null, false), "NATIVE_CONSOLE_UNAVAILABLE")
  assert.equal(resolveProjectPackageMutationBlock({ ...ready, workspace: { kind: "leaf", root: "D:\\mono" } }, null, false), "WORKSPACE_LEAF")
  assert.equal(resolveProjectPackageMutationBlock({ ...ready, workspace: { kind: "root", root: "D:\\mono" } }, null, false), null)
  assert.equal(resolveProjectPackageMutationBlock({ ...ready, workspace: { kind: "standalone", root: null } }, null, false), null)
})

test("selectOutdatedBatchNames collects unique outdated dependency names capped at limit", () => {
  const deps = [
    { name: "pkg-a", declarations: [{ group: "dependencies", spec: "^1.0.0" }], lockedVersions: ["1.0.0"] },
    { name: "pkg-b", declarations: [{ group: "devDependencies", spec: "^1.0.0" }], lockedVersions: ["1.0.0"] },
    { name: "pkg-c", declarations: [{ group: "dependencies", spec: "^1.0.0" }], lockedVersions: ["1.0.0"] },
  ]
  const job = {
    outdated: {
      items: [
        { name: "pkg-a", behindWanted: true, behindLatest: false },
        { name: "pkg-b", behindWanted: false, behindLatest: true },
        { name: "pkg-c", behindWanted: false, behindLatest: false },
      ],
    },
  }
  assert.deepEqual(selectOutdatedBatchNames(deps, job, 50), ["pkg-a", "pkg-b"])
  assert.deepEqual(selectOutdatedBatchNames(deps, job, 1), ["pkg-a"])
  assert.deepEqual(selectOutdatedBatchNames(deps, null, 50), [])
})
