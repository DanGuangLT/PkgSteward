import assert from "node:assert/strict"
import test from "node:test"
import {
  advisorySeverityBadgeVariant,
  canUpgradeDependency,
  decideAutoProjectAnalysisAction,
  formatScriptCopyCommand,
  reconcileRunnerSelectionAfterMutation,
  resolveProjectPackageMutationBlock,
  selectOutdatedBatchNames,
  shouldAutoRecheckProjectAfterMutation,
  summarizeOutdatedBatch,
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

test("selectOutdatedBatchNames and summarizeOutdatedBatch select only range-updatable non-peer packages within limit", () => {
  const deps = [
    { name: "pkg-wanted", declarations: [{ group: "dependencies", spec: "^1.0.0" }], lockedVersions: ["1.0.0"] },
    { name: "pkg-latest-only", declarations: [{ group: "devDependencies", spec: "9.39.5" }], lockedVersions: ["9.39.5"] },
    { name: "pkg-both", declarations: [{ group: "dependencies", spec: "^1.0.0" }], lockedVersions: ["1.0.0"] },
    { name: "pkg-peer-only", declarations: [{ group: "peerDependencies", spec: "^1.0.0" }], lockedVersions: ["1.0.0"] },
    { name: "pkg-current", declarations: [{ group: "dependencies", spec: "^1.0.0" }], lockedVersions: ["1.0.0"] },
  ]
  const job = {
    status: "completed",
    stale: false,
    scanId: "scan-1",
    inputHash: "hash-1",
    outdated: {
      items: [
        { name: "pkg-wanted", declaredSpec: "^1.0.0", behindWanted: true, behindLatest: false },
        { name: "pkg-latest-only", declaredSpec: "9.39.5", behindWanted: false, behindLatest: true },
        { name: "pkg-both", declaredSpec: "^1.0.0", behindWanted: true, behindLatest: true },
        { name: "pkg-peer-only", declaredSpec: "^1.0.0", behindWanted: true, behindLatest: true },
        { name: "pkg-current", declaredSpec: "^1.0.0", behindWanted: false, behindLatest: false },
      ],
    },
  }
  assert.deepEqual(selectOutdatedBatchNames(deps, job, 50), ["pkg-wanted", "pkg-both"])
  assert.deepEqual(summarizeOutdatedBatch(deps, job, 50), {
    updatableNames: ["pkg-wanted", "pkg-both"],
    latestOnlyCount: 1,
    stale: false,
  })
  // Enforcing limit never miscounts skipped behindWanted packages as latestOnlyCount.
  assert.deepEqual(summarizeOutdatedBatch(deps, job, 1), {
    updatableNames: ["pkg-wanted"],
    latestOnlyCount: 1,
    stale: false,
  })
  assert.deepEqual(selectOutdatedBatchNames(deps, job, 1), ["pkg-wanted"])
  assert.deepEqual(summarizeOutdatedBatch(deps, null, 50), {
    updatableNames: [],
    latestOnlyCount: 0,
    stale: false,
  })
})

test("summarizeOutdatedBatch filters multi-spec rows by non-peer declaredSpec without double counting", () => {
  const deps = [
    {
      name: "pkg-mixed-wanted",
      declarations: [
        { group: "peerDependencies", spec: ">=1.0.0" },
        { group: "devDependencies", spec: "^1.2.0" },
        { group: "dependencies", spec: "1.0.0" },
      ],
      lockedVersions: ["1.0.0", "1.2.0"],
    },
    {
      name: "pkg-mixed-peer-ignored",
      declarations: [
        { group: "peerDependencies", spec: ">=1.0.0" },
        { group: "devDependencies", spec: "2.0.0" },
      ],
      lockedVersions: ["2.0.0"],
    },
  ]
  const job = {
    status: "completed",
    stale: false,
    outdated: {
      items: [
        { name: "pkg-mixed-wanted", declaredSpec: ">=1.0.0", behindWanted: false, behindLatest: true },
        { name: "pkg-mixed-wanted", declaredSpec: "^1.2.0", behindWanted: true, behindLatest: true },
        { name: "pkg-mixed-wanted", declaredSpec: "1.0.0", behindWanted: false, behindLatest: true },
        { name: "pkg-mixed-peer-ignored", declaredSpec: ">=1.0.0", behindWanted: true, behindLatest: true },
        { name: "pkg-mixed-peer-ignored", declaredSpec: "2.0.0", behindWanted: false, behindLatest: true },
      ],
    },
  }
  assert.deepEqual(summarizeOutdatedBatch(deps, job, 50), {
    updatableNames: ["pkg-mixed-wanted"],
    latestOnlyCount: 1,
    stale: false,
  })
})

test("summarizeOutdatedBatch blocks stale, input-mismatched, or non-completed jobs", () => {
  const deps = [
    { name: "pkg-a", declarations: [{ group: "dependencies", spec: "^1.0.0" }], lockedVersions: ["1.0.0"] },
    { name: "pkg-b", declarations: [{ group: "dependencies", spec: "1.0.0" }], lockedVersions: ["1.0.0"] },
  ]
  const baseJob = {
    status: "completed",
    stale: false,
    scanId: "scan-1",
    inputHash: "hash-1",
    outdated: {
      items: [
        { name: "pkg-a", behindWanted: true, behindLatest: false },
        { name: "pkg-b", behindWanted: false, behindLatest: true },
      ],
    },
  }
  assert.deepEqual(
    summarizeOutdatedBatch(deps, { ...baseJob, stale: true }, 50, { inputHash: "hash-1", scanId: "scan-1" }),
    { updatableNames: [], latestOnlyCount: 0, stale: true },
  )
  assert.deepEqual(
    summarizeOutdatedBatch(deps, baseJob, 50, { inputHash: "hash-2", scanId: "scan-1" }),
    { updatableNames: [], latestOnlyCount: 0, stale: true },
  )
  assert.deepEqual(
    summarizeOutdatedBatch(deps, baseJob, 50, { inputHash: "hash-1", scanId: "scan-2" }),
    { updatableNames: [], latestOnlyCount: 0, stale: true },
  )
  for (const status of ["running", "cancelled", "failed", "timed_out"]) {
    assert.deepEqual(
      summarizeOutdatedBatch(deps, { ...baseJob, status }, 50, { inputHash: "hash-1", scanId: "scan-1" }),
      { updatableNames: [], latestOnlyCount: 0, stale: false },
    )
    assert.deepEqual(
      summarizeOutdatedBatch(deps, { ...baseJob, status }, 50, { inputHash: "hash-2", scanId: "scan-1" }),
      { updatableNames: [], latestOnlyCount: 0, stale: true },
    )
  }
})

test("reconcileRunnerSelectionAfterMutation clears or prunes packages only on successful package mutations", () => {
  const baseJob = {
    status: "completed",
    exitCode: 0,
    action: "update_many",
    package: null,
    packages: ["pkg-a", "pkg-b"],
  }
  for (const action of ["update_many", "update_all", "audit_fix", "install_all", "ci"]) {
    assert.deepEqual(
      reconcileRunnerSelectionAfterMutation({ action: "update_many", packages: ["pkg-a", "pkg-b"] }, { ...baseJob, action }),
      { action: "update_many", packages: [] },
    )
  }
  for (const action of ["update_one", "upgrade_one", "uninstall_one"]) {
    assert.deepEqual(
      reconcileRunnerSelectionAfterMutation(
        { action: "update_many", packages: ["pkg-a", "pkg-b"] },
        { ...baseJob, action, package: "pkg-a", packages: undefined },
      ),
      { action: "update_many", packages: ["pkg-b"] },
    )
  }
  assert.deepEqual(
    reconcileRunnerSelectionAfterMutation(
      { action: "uninstall_one", package: "pkg-a" },
      { ...baseJob, action: "uninstall_one", package: "pkg-a", packages: undefined },
    ),
    { action: "uninstall_one", package: "" },
  )
  assert.deepEqual(
    reconcileRunnerSelectionAfterMutation(
      { action: "uninstall_one", package: "pkg-other" },
      { ...baseJob, action: "uninstall_one", package: "pkg-a", packages: undefined },
    ),
    { action: "uninstall_one", package: "pkg-other" },
  )
  // Unchanged on non-completed, non-zero exit, or script runs.
  const selection = { action: "update_many", packages: ["pkg-a"] }
  assert.equal(reconcileRunnerSelectionAfterMutation(selection, { ...baseJob, status: "failed" }), selection)
  assert.equal(reconcileRunnerSelectionAfterMutation(selection, { ...baseJob, exitCode: 1 }), selection)
  assert.equal(reconcileRunnerSelectionAfterMutation(selection, { ...baseJob, action: "script", packages: undefined }), selection)
})

test("shouldAutoRecheckProjectAfterMutation allows only completed unlocked package mutations on the same project", () => {
  const baseJob = {
    requestPath: "D:\\Projects\\App",
    path: "D:\\Projects\\CanonicalApp",
    status: "completed",
    exitCode: 0,
    gateHeld: false,
    action: "update_many",
  }
  for (const action of [
    "update_many",
    "update_all",
    "update_one",
    "upgrade_one",
    "install_one",
    "install_all",
    "uninstall_one",
    "ci",
    "audit_fix",
  ]) {
    assert.equal(
      shouldAutoRecheckProjectAfterMutation({ ...baseJob, action }, "d:\\projects\\app", "D:\\Projects\\CanonicalApp"),
      true,
    )
    assert.equal(
      shouldAutoRecheckProjectAfterMutation(
        { ...baseJob, requestPath: "D:\\Other", action },
        "D:\\Requested",
        "d:\\projects\\canonicalapp",
      ),
      true,
    )
  }
  assert.equal(shouldAutoRecheckProjectAfterMutation({ ...baseJob, action: "script" }, "D:\\Projects\\App"), false)
  for (const status of ["running", "stopping", "failed", "cancelled", "timed_out", "termination_failed"]) {
    assert.equal(shouldAutoRecheckProjectAfterMutation({ ...baseJob, status }, "D:\\Projects\\App"), false)
  }
  assert.equal(shouldAutoRecheckProjectAfterMutation({ ...baseJob, exitCode: 1 }, "D:\\Projects\\App"), false)
  assert.equal(shouldAutoRecheckProjectAfterMutation({ ...baseJob, exitCode: null }, "D:\\Projects\\App"), false)
  assert.equal(shouldAutoRecheckProjectAfterMutation({ ...baseJob, gateHeld: true }, "D:\\Projects\\App"), false)
  assert.equal(
    shouldAutoRecheckProjectAfterMutation(baseJob, "D:\\OtherProject", "D:\\AnotherCanonical"),
    false,
  )
})

test("decideAutoProjectAnalysisAction handles noop, wait, consume_only, and start safely", () => {
  const ready = {
    autoRecheckJobId: "job-2",
    lastConsumedJobId: "job-1",
    hasLocal: true,
    blocked: false,
    busy: false,
    refreshing: false,
    runnerBusy: false,
  }
  assert.equal(decideAutoProjectAnalysisAction({ ...ready, autoRecheckJobId: null }), "noop")
  assert.equal(decideAutoProjectAnalysisAction({ ...ready, autoRecheckJobId: "job-1" }), "noop")
  assert.equal(decideAutoProjectAnalysisAction({ ...ready, hasLocal: false }), "wait")
  assert.equal(decideAutoProjectAnalysisAction({ ...ready, refreshing: true }), "wait")
  assert.equal(decideAutoProjectAnalysisAction({ ...ready, runnerBusy: true }), "wait")
  assert.equal(decideAutoProjectAnalysisAction({ ...ready, blocked: true }), "consume_only")
  assert.equal(decideAutoProjectAnalysisAction({ ...ready, busy: true }), "consume_only")
  assert.equal(decideAutoProjectAnalysisAction(ready), "start")
})
