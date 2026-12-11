import { extractApiReason } from "../api/error-reason.ts"
import { ApiError } from "../api/response.ts"
import { initialRunnerLogs } from "./runner-log-view.ts"
import type {
  ConsoleShell,
  RunAction,
  RunDependencyGroup,
  RunJob,
  RunLatestHold,
  RunLatestResult,
  RunRecoveryHold,
  RunRequest,
  RunnerContext,
} from "@/lib/api/types"
import type { RunnerLogs } from "@/lib/npm-runner/runner-log-view"

export const CONSOLE_SHELLS: readonly ConsoleShell[] = ["cmd", "powershell"]
export const RUN_DEPENDENCY_GROUPS: readonly RunDependencyGroup[] = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
]

export function normalizeConsoleShell(value: unknown): ConsoleShell {
  return value === "powershell" ? "powershell" : "cmd"
}

export function withoutConsoleShell(
  selection: RunnerSelection,
): Omit<RunnerSelection, "consoleShell"> {
  const next: Omit<RunnerSelection, "consoleShell"> = { action: selection.action }
  if (selection.package !== undefined) next.package = selection.package
  if (selection.packages !== undefined) next.packages = [...selection.packages]
  if (selection.dependencyGroup !== undefined) next.dependencyGroup = selection.dependencyGroup
  if (selection.script !== undefined) next.script = selection.script
  return next
}

export function isRecoveryHold(value: unknown): value is RunRecoveryHold {
  return (
    typeof value === "object"
    && value !== null
    && "active" in value
    && typeof value.active === "boolean"
    && "reason" in value
    && typeof value.reason === "string"
    && "journalPath" in value
    && typeof value.journalPath === "string"
  )
}

export function isLatestRecoveryHold(value: RunLatestResult): value is RunLatestHold {
  return "job" in value && value.job === null && "recoveryHold" in value && isRecoveryHold(value.recoveryHold)
}

export interface RunnerConflict { reason: "RUNNING"; jobId: string; requestPath: string }
export interface RunnerError {
  code: string
  statusCode?: number
  conflict?: RunnerConflict
  recoveryHold?: RunRecoveryHold
}
export interface RunnerSelection {
  action: RunAction
  package?: string
  packages?: string[]
  dependencyGroup?: RunDependencyGroup
  script?: string
  consoleShell?: ConsoleShell
}
export interface RunnerState {
  phase: "idle" | "starting" | "tracking" | "lost"
  context: RunnerContext | null
  requestPath: string | null
  generation: number
  requestId: string | null
  jobId: string | null
  job: RunJob | null
  recoveryHold: RunRecoveryHold | null
  logs: RunnerLogs
  error: RunnerError | null
  pollError: string | null
  contextError: string | null
  startUnknown: boolean
  cancelUnknown: boolean
  cancelPending: boolean
  clearPending: boolean
  refreshing: boolean
}

export function initialRunnerState(
  context: RunnerContext | null = null,
): RunnerState {
  return { phase: "idle", context, requestPath: context?.requestPath ?? null, generation: 0,
    requestId: null, jobId: null, job: null,
    recoveryHold: context?.recoveryHold?.active ? context.recoveryHold : null,
    logs: initialRunnerLogs(),
    error: null, pollError: null,
    contextError: null, startUnknown: false, cancelUnknown: false, cancelPending: false,
    clearPending: false, refreshing: false }
}
export function isRunActive(job: Pick<RunJob, "status" | "gateHeld">): boolean {
  return job.gateHeld || job.status === "running" || job.status === "stopping" || job.status === "termination_failed"
}
export function isRunSuccessful(job: RunJob): boolean {
  return job.status === "completed" && job.exitCode === 0 && job.failureCode === null
    && job.terminationVerified && job.auditWritten && !job.gateHeld && !job.refreshRequired
}
export function runnerError(cause: unknown): RunnerError {
  if (!(cause instanceof ApiError)) return { code: "UNKNOWN" }
  const { code, reason, statusCode } = extractApiReason(cause)
  const error: RunnerError = { code, statusCode }
  const details = cause.details
  if (typeof details === "object" && details !== null && statusCode === 409 && cause.code === "CONFLICT") {
    if (reason === "RUNNING" && "jobId" in details && typeof details.jobId === "string" && details.jobId
      && "requestPath" in details && typeof details.requestPath === "string" && details.requestPath) {
      error.conflict = { reason: "RUNNING", jobId: details.jobId, requestPath: details.requestPath }
    }
    if (reason === "RECOVERY_HOLD" && "recoveryHold" in details && isRecoveryHold(details.recoveryHold)) {
      error.recoveryHold = details.recoveryHold
    }
  }
  return error
}
export function runnerFollowHref(conflict: RunnerConflict): string {
  return `/projects?${new URLSearchParams({ path: conflict.requestPath })}`
}

const packageName = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/
const exactVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/
function validPackage(value: string, versionAllowed: boolean): boolean {
  const separator = value.indexOf("@", value.startsWith("@") ? 1 : 0)
  const name = separator === -1 ? value : value.slice(0, separator)
  if (name.length > 214 || name.includes("..") || !packageName.test(name)) return false
  if (separator === -1) return true
  if (!versionAllowed) return false
  const version = value.slice(separator + 1)
  // Giống semver.valid ở BE: major/minor/patch vượt Number.MAX_SAFE_INTEGER là không hợp lệ.
  const exact = exactVersion.exec(version)
  const safeExact = exact !== null && exact.slice(1, 4).every(part => Number(part) <= Number.MAX_SAFE_INTEGER)
  return version.length <= 128 && (safeExact || /^[a-z][a-z0-9-]{0,63}$/.test(version))
}
function validScriptName(name: string): boolean {
  return (
    name.trim() === name
    && !name.includes("..")
    && !name.endsWith("/")
    && !name.endsWith(".")
    && /^[A-Za-z0-9][A-Za-z0-9:._/-]{0,127}$/.test(name)
  )
}

function selectionError(context: RunnerContext, selection: RunnerSelection): string | null {
  if (context.workspace?.kind === "leaf" && selection.action !== "script") {
    return "WORKSPACE_LEAF"
  }
  switch (selection.action) {
    case "install_all":
    case "update_all":
    case "audit_fix":
      return null
    case "ci":
      return context.warnings.includes("NO_LOCKFILE") ? "NO_LOCKFILE" : null
    case "install_one": {
      if (selection.dependencyGroup !== undefined && !RUN_DEPENDENCY_GROUPS.includes(selection.dependencyGroup)) {
        return "INVALID_PACKAGE_SPEC"
      }
      return typeof selection.package === "string" && validPackage(selection.package, true) ? null : "INVALID_PACKAGE_SPEC"
    }
    case "update_one":
    case "upgrade_one":
    case "uninstall_one":
      return typeof selection.package === "string" && validPackage(selection.package, false) ? null : "INVALID_PACKAGE_SPEC"
    case "update_many": {
      if (!Array.isArray(selection.packages) || selection.packages.length < 1 || selection.packages.length > 50) {
        return "INVALID_PACKAGE_SPEC"
      }
      const seen = new Set<string>()
      for (const entry of selection.packages) {
        if (typeof entry !== "string" || !validPackage(entry, false) || seen.has(entry)) {
          return "INVALID_PACKAGE_SPEC"
        }
        seen.add(entry)
      }
      return null
    }
    case "script": {
      if (!selection.script || !validScriptName(selection.script)) return "SCRIPT_NAME_UNSUPPORTED"
      const declared = context.scripts.find(script => script.name === selection.script)
      return !declared ? "SCRIPT_NOT_FOUND" : !declared.eligible || !declared.command.trim() ? "SCRIPT_NAME_UNSUPPORTED" : null
    }
    default: return "VALIDATION_ERROR"
  }
}
export function runnerEligibility(state: RunnerState, selection: RunnerSelection): string | null {
  if (state.startUnknown) return "START_UNKNOWN"
  if (state.recoveryHold?.active || state.error?.code === "RECOVERY_HOLD" || state.clearPending) return "RECOVERY_HOLD"
  if (state.phase === "starting" || ((state.phase === "tracking" || state.phase === "lost") && !state.job)
    || state.cancelPending || (state.job && isRunActive(state.job))) return "RUNNING"
  if (state.error?.code === "RUNNING" || state.error?.code === "READERS_RUNNING") return state.error.code
  if (state.refreshing) return "REFRESHING"
  if (!state.context) return state.contextError ?? "PROJECT_NOT_SCANNED"
  if (!state.context.available || state.context.reason) return state.context.reason ?? "UNKNOWN"
  if (state.context.nativeConsoleAvailable === false) return "NATIVE_CONSOLE_UNAVAILABLE"
  return selectionError(state.context, selection)
}
export function buildRunRequest(
  context: RunnerContext,
  selection: RunnerSelection,
  requestId: string,
): RunRequest {
  const error = selectionError(context, selection)
  if (error) throw new ApiError(400, "Invalid run selection.", error)
  const input: RunRequest = {
    path: context.requestPath,
    action: selection.action,
    consoleShell: normalizeConsoleShell(selection.consoleShell),
    inputHash: context.inputHash,
    requestId,
  }
  if (["install_one", "update_one", "upgrade_one", "uninstall_one"].includes(selection.action)) input.package = selection.package
  if (selection.action === "install_one" && selection.dependencyGroup !== undefined) input.dependencyGroup = selection.dependencyGroup
  if (selection.action === "update_many" && selection.packages) input.packages = [...selection.packages]
  if (selection.action === "script") input.script = selection.script
  return input
}
