import { test } from "node:test"
import assert from "node:assert/strict"
import { ApiError } from "../api/response.ts"
import {
  initialRunnerState,
  isRunActive,
  isRunSuccessful,
  normalizeConsoleShell,
  runnerError,
  runnerEligibility,
  buildRunRequest,
  runnerFollowHref,
  withoutConsoleShell,
} from "./runner-policy.ts"

// TEST data; không phải yêu cầu nghiệp vụ.
const context = { path: "D:\\TEST", requestPath: "D:\\TEST-alias", inputHash: "a".repeat(64), available: true,
  manager: "npm", version: "11.0.0", reason: null, warnings: ["NO_LOCKFILE"], scripts: [{ name: "install", command: "TEST", eligible: true }, { name: "--bad", command: "TEST", eligible: false }] }
const requestId = "00000000-0000-4000-8000-000000000001"

test("eligibility exposes availability, busy and uncertainty without inventing manager rules", () => {
  const base = initialRunnerState(context)
  assert.equal(runnerEligibility(base, { action: "install_all" }), null)
  for (const status of ["running", "stopping", "termination_failed"]) {
    assert.equal(isRunActive({ status, gateHeld: false }), true)
    assert.equal(runnerEligibility({ ...base, job: { status, gateHeld: false } }, { action: "install_all" }), "RUNNING")
  }
  for (const status of ["completed", "failed", "cancelled", "timed_out"]) {
    assert.equal(isRunActive({ status, gateHeld: false }), false)
    assert.equal(isRunActive({ status, gateHeld: true }), true)
  }
  assert.equal(runnerEligibility({ ...base, startUnknown: true }, { action: "install_all" }), "START_UNKNOWN")
  assert.equal(runnerEligibility({ ...base, context: { ...context, available: false, reason: "UNSUPPORTED_MANAGER", manager: "yarn" } }, { action: "install_all" }), "UNSUPPORTED_MANAGER")
  assert.equal(runnerEligibility({ ...base, context: { ...context, manager: "yarn" } }, { action: "install_all" }), null)
  for (const reason of ["READERS_RUNNING", "RUNNING"]) {
    const error = runnerError(new ApiError(409, "TEST private", "CONFLICT", { reason, jobId: requestId, requestPath: context.path }))
    assert.equal(runnerEligibility({ ...base, error }, { action: "install_all" }), reason)
  }
})

test("payloads include only action-specific fields and validate conservative package/script grammar", () => {
  const base = { path: context.requestPath, inputHash: context.inputHash, requestId, consoleShell: "cmd" }
  for (const action of ["install_all", "update_all"]) assert.deepEqual(buildRunRequest(context, { action, package: "ignored", script: "ignored" }, requestId), { ...base, action })
  assert.deepEqual(buildRunRequest(context, { action: "install_all", consoleShell: "powershell" }, requestId), { ...base, action: "install_all", consoleShell: "powershell" })
  assert.equal(normalizeConsoleShell("powershell"), "powershell")
  for (const bad of [undefined, null, "", "pwsh", "bash", "C:\\Windows\\System32\\cmd.exe"]) {
    assert.equal(normalizeConsoleShell(bad), "cmd")
  }
  assert.equal(buildRunRequest(context, { action: "install_all", consoleShell: "bash" }, requestId).consoleShell, "cmd")
  for (const spec of ["alpha", "@scope/pkg", "alpha@latest", "@scope/pkg@1.2.3-beta.1+build"]) {
    assert.equal(buildRunRequest(context, { action: "install_one", package: spec }, requestId).package, spec)
  }
  for (const action of ["update_one", "uninstall_one"]) {
    assert.equal(buildRunRequest(context, { action, package: "@scope/pkg" }, requestId).package, "@scope/pkg")
    assert.throws(() => buildRunRequest(context, { action, package: "alpha@1.2.3" }, requestId), { code: "INVALID_PACKAGE_SPEC" })
  }
  for (const spec of ["--global", "alpha beta", "a..b", "A", "../x", "file:x", "https://x", "alpha@^1", "alpha@01.2.3", "alpha@9007199254740992.0.0", "alpha@1.2.3-01", "alpha@1.2.3;whoami", "alpha@*", "alpha\n", "a".repeat(215)]) {
    assert.throws(() => buildRunRequest(context, { action: "install_one", package: spec }, requestId), { code: "INVALID_PACKAGE_SPEC" })
  }
  assert.deepEqual(buildRunRequest(context, { action: "script", script: "install" }, requestId), { ...base, action: "script", script: "install" })
  for (const script of ["--bad", "missing", "__proto__"]) assert.throws(() => buildRunRequest(context, { action: "script", script }, requestId))
})

test("errors use codes/reasons only; running conflict offers explicit encoded navigation", () => {
  const details = { reason: "RUNNING", jobId: requestId, requestPath: "D:\\TEST #&+" }
  const error = runnerError(new ApiError(409, "TEST private", "CONFLICT", details))
  assert.equal(error.code, "RUNNING")
  assert.deepEqual(error.conflict, details)
  assert.equal(new URL(runnerFollowHref(error.conflict), "http://localhost").searchParams.get("path"), details.requestPath)
  for (const malformed of [{ ...details, requestPath: "" }, { ...details, jobId: 3 }, { ...details, reason: "READERS_RUNNING" }]) {
    assert.equal(runnerError(new ApiError(409, "TEST", "CONFLICT", malformed)).conflict, undefined)
  }
  assert.equal(runnerError(new Error("TEST private")).code, "UNKNOWN")
})

test("exit zero does not hide audit/cache/termination failure", () => {
  const clean = { status: "completed", exitCode: 0, failureCode: null, gateHeld: false, terminationVerified: true, auditWritten: true, refreshRequired: false }
  assert.equal(isRunSuccessful(clean), true)
  for (const patch of [{ status: "failed" }, { failureCode: "AUDIT_WRITE_FAILED" }, { auditWritten: false }, { gateHeld: true }, { terminationVerified: false }, { refreshRequired: true }, { exitCode: null }]) {
    assert.equal(isRunSuccessful({ ...clean, ...patch }), false)
  }
})

test("recoveryHold blocks Run without a job and extracts recovery details without auto fallback", () => {
  const hold = { active: true, reason: "UNRESOLVED_NATIVE_SESSION", journalPath: "D:\\TEST\\journal.json" }
  const heldState = { ...initialRunnerState(context), recoveryHold: hold, job: null }
  assert.equal(runnerEligibility(heldState, { action: "install_all", consoleShell: "powershell" }), "RECOVERY_HOLD")
  const conflict = runnerError(new ApiError(409, "TEST hold", "CONFLICT", { reason: "RECOVERY_HOLD", recoveryHold: hold }))
  assert.equal(conflict.code, "RECOVERY_HOLD")
  assert.deepEqual(conflict.recoveryHold, hold)
  assert.equal(runnerEligibility({ ...initialRunnerState(context), error: conflict }, { action: "install_all" }), "RECOVERY_HOLD")
  const mismatch = runnerError(new ApiError(409, "TEST mismatch", "CONFLICT", { reason: "REQUEST_MISMATCH", jobId: requestId }))
  assert.equal(mismatch.code, "REQUEST_MISMATCH")
  assert.equal(
    runnerEligibility({ ...initialRunnerState({ ...context, nativeConsoleAvailable: false }) }, { action: "install_all" }),
    "NATIVE_CONSOLE_UNAVAILABLE",
  )
})

test("runnerError promotes details.reason on generic 400/403/404/409 errors while preserving conflict and recoveryHold", () => {
  const cases = [
    [404, "NOT_FOUND", "PROJECT_DIR_MISSING"],
    [404, "NOT_FOUND", "MANIFEST_MISSING"],
    [400, "VALIDATION_ERROR", "MANIFEST_INVALID_JSON"],
    [403, "FORBIDDEN", "MANIFEST_UNREADABLE"],
    [403, "FORBIDDEN", "PROJECT_SYMLINK_REPLACED"],
    [400, "VALIDATION_ERROR", "SHRINKWRAP_UNSUPPORTED_NPM12"],
    [400, "VALIDATION_ERROR", "ANCESTOR_CONFIG_ERROR"],
    [409, "CONFLICT", "DEV_ENGINES_NOT_MANAGED"],
    [400, "VALIDATION_ERROR", "DEV_ENGINES_UNSUPPORTED"],
    [400, "VALIDATION_ERROR", "WORKSPACE_CONFIG_UNSUPPORTED"],
  ]
  for (const [status, code, reason] of cases) {
    const err = runnerError(new ApiError(status, "TEST", code, { reason }))
    assert.equal(err.code, reason)
    assert.equal(err.statusCode, status)
  }
  const nonGeneric = runnerError(new ApiError(409, "TEST", "INPUT_CHANGED", { reason: "MANIFEST_MISSING" }))
  assert.equal(nonGeneric.code, "INPUT_CHANGED")
})

test("withoutConsoleShell strips consoleShell so non-shell edits never overwrite per-project overrides", () => {
  const full = {
    action: "script",
    script: "dev",
    package: "pkg",
    packages: ["alpha"],
    dependencyGroup: "devDependencies",
    consoleShell: "cmd",
  }
  const stripped = withoutConsoleShell(full)
  assert.deepEqual(stripped, {
    action: "script",
    script: "dev",
    package: "pkg",
    packages: ["alpha"],
    dependencyGroup: "devDependencies",
  })
  assert.equal("consoleShell" in stripped, false)
})

test("supports P1 runner actions (upgrade_one, update_many, ci, audit_fix, dependencyGroup, dot/slash script names)", () => {
  const withLock = { ...context, warnings: [], scripts: [...context.scripts, { name: "test.e2e", command: "echo ok", eligible: true }, { name: "build/web", command: "echo ok", eligible: true }] }
  const installDev = buildRunRequest(withLock, { action: "install_one", package: "alpha", dependencyGroup: "devDependencies" }, requestId)
  assert.equal(installDev.dependencyGroup, "devDependencies")

  const upgrade = buildRunRequest(withLock, { action: "upgrade_one", package: "alpha" }, requestId)
  assert.equal(upgrade.package, "alpha")
  assert.throws(() => buildRunRequest(withLock, { action: "upgrade_one", package: "alpha@latest" }, requestId), { code: "INVALID_PACKAGE_SPEC" })

  const batch = buildRunRequest(withLock, { action: "update_many", packages: ["alpha", "@scope/beta"] }, requestId)
  assert.deepEqual(batch.packages, ["alpha", "@scope/beta"])
  assert.throws(() => buildRunRequest(withLock, { action: "update_many", packages: [] }, requestId), { code: "INVALID_PACKAGE_SPEC" })
  assert.throws(() => buildRunRequest(withLock, { action: "update_many", packages: ["alpha", "alpha"] }, requestId), { code: "INVALID_PACKAGE_SPEC" })

  assert.equal(buildRunRequest(withLock, { action: "ci" }, requestId).action, "ci")
  assert.throws(() => buildRunRequest(context, { action: "ci" }, requestId), { code: "NO_LOCKFILE" })
  assert.equal(buildRunRequest(withLock, { action: "audit_fix" }, requestId).action, "audit_fix")

  assert.equal(buildRunRequest(withLock, { action: "script", script: "test.e2e" }, requestId).script, "test.e2e")
  assert.equal(buildRunRequest(withLock, { action: "script", script: "build/web" }, requestId).script, "build/web")
})

test("gates non-script runner actions on workspace leaf while allowing declared scripts", () => {
  const leaf = {
    ...context,
    manager: "pnpm",
    warnings: [],
    workspace: { kind: "leaf", root: "D:\\work\\mono-root" },
  }
  const baseState = initialRunnerState(leaf)
  assert.equal(runnerEligibility(baseState, { action: "install_all" }), "WORKSPACE_LEAF")
  assert.equal(runnerEligibility(baseState, { action: "install_one", package: "alpha" }), "WORKSPACE_LEAF")
  assert.equal(runnerEligibility(baseState, { action: "update_many", packages: ["alpha"] }), "WORKSPACE_LEAF")
  assert.equal(runnerEligibility(baseState, { action: "ci" }), "WORKSPACE_LEAF")
  assert.equal(runnerEligibility(baseState, { action: "audit_fix" }), "WORKSPACE_LEAF")
  assert.equal(runnerEligibility(baseState, { action: "script", script: "install" }), null)
  assert.throws(() => buildRunRequest(leaf, { action: "install_all" }, requestId), { code: "WORKSPACE_LEAF" })
  assert.equal(buildRunRequest(leaf, { action: "script", script: "install" }, requestId).action, "script")
})
