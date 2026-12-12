import type {
  DependencyDeclaration,
  ProjectAdvisory,
  ProjectAnalysisJob,
  ProjectDependency,
  ProjectManager,
  RunJob,
  RunnerContext,
} from "@/lib/api/types"
import type { RunnerSelection } from "@/lib/npm-runner/runner-policy"

export function advisorySeverityBadgeVariant(
  severity: ProjectAdvisory["severity"],
): "destructive" | "warning" | "secondary" | "outline" {
  switch (severity) {
    case "critical":
    case "high":
      return "destructive"
    case "moderate":
      return "warning"
    case "low":
    case "info":
      return "secondary"
    case "unknown":
    default:
      return "outline"
  }
}

export function canUpgradeDependency(dependency: ProjectDependency): boolean {
  return dependency.declarations.some((declaration) => declaration.group !== "peerDependencies")
}

export function formatScriptCopyCommand(manager: ProjectManager, scriptName: string): string {
  if (manager === "pnpm") return `pnpm run ${scriptName}`
  if (manager === "yarn") return `yarn ${scriptName}`
  return `npm run ${scriptName}`
}

export function resolveProjectPackageMutationBlock(
  context: Pick<RunnerContext, "available" | "reason" | "nativeConsoleAvailable" | "workspace"> | null,
  contextError: string | null,
  runnerBusy: boolean,
): string | null {
  if (runnerBusy) return "RUNNING"
  if (!context) return contextError ?? "PROJECT_NOT_SCANNED"
  if (!context.available || context.reason) return context.reason ?? "UNKNOWN"
  if (context.nativeConsoleAvailable === false) return "NATIVE_CONSOLE_UNAVAILABLE"
  if (context.workspace?.kind === "leaf") return "WORKSPACE_LEAF"
  return null
}

export interface ProjectAnalysisFreshnessTarget {
  inputHash?: string | null
  scanId?: string | null
}

export interface OutdatedBatchSummary {
  updatableNames: string[]
  latestOnlyCount: number
  stale: boolean
}

export function summarizeOutdatedBatch(
  dependencies: readonly (Pick<ProjectDependency, "name"> & {
    declarations?: readonly DependencyDeclaration[]
  })[],
  job: (Pick<ProjectAnalysisJob, "outdated"> &
    Partial<Pick<ProjectAnalysisJob, "status" | "stale" | "inputHash" | "scanId">>) | null,
  limit = 50,
  expected: ProjectAnalysisFreshnessTarget | null = null,
): OutdatedBatchSummary {
  if (!job) {
    return { updatableNames: [], latestOnlyCount: 0, stale: false }
  }
  const inputMismatch = Boolean(
    (expected?.inputHash && job.inputHash !== undefined && job.inputHash !== expected.inputHash)
    || (expected?.scanId && job.scanId !== undefined && job.scanId !== expected.scanId),
  )
  const stale = job.stale === true || inputMismatch
  if (stale || (job.status !== undefined && job.status !== "completed") || limit <= 0) {
    return { updatableNames: [], latestOnlyCount: 0, stale }
  }

  const rowsByName = new Map<string, ProjectAnalysisJob["outdated"]["items"][number][]>()
  for (const row of job.outdated.items) {
    const existing = rowsByName.get(row.name) ?? []
    existing.push(row)
    rowsByName.set(row.name, existing)
  }

  const updatableNames: string[] = []
  let latestOnlyCount = 0
  const seen = new Set<string>()
  for (const dependency of dependencies) {
    if (seen.has(dependency.name)) continue
    seen.add(dependency.name)
    const rawRows = rowsByName.get(dependency.name)
    if (!rawRows?.length) continue

    let rows = rawRows
    if (dependency.declarations !== undefined) {
      const nonPeerSpecs = new Set(
        dependency.declarations
          .filter(declaration => declaration.group !== "peerDependencies")
          .map(declaration => declaration.spec),
      )
      if (nonPeerSpecs.size === 0) continue
      rows = rawRows.filter(
        row => row.declaredSpec === undefined || nonPeerSpecs.has(row.declaredSpec),
      )
    }

    if (rows.some(row => row.behindWanted === true)) {
      if (updatableNames.length < limit) {
        updatableNames.push(dependency.name)
      }
      continue
    }
    if (rows.some(row => row.behindLatest === true)) {
      latestOnlyCount += 1
    }
  }

  return { updatableNames, latestOnlyCount, stale: false }
}

export function selectOutdatedBatchNames(
  dependencies: readonly (Pick<ProjectDependency, "name"> & {
    declarations?: readonly DependencyDeclaration[]
  })[],
  job: (Pick<ProjectAnalysisJob, "outdated"> &
    Partial<Pick<ProjectAnalysisJob, "status" | "stale" | "inputHash" | "scanId">>) | null,
  limit = 50,
  expected: ProjectAnalysisFreshnessTarget | null = null,
): string[] {
  return summarizeOutdatedBatch(dependencies, job, limit, expected).updatableNames
}

export function reconcileRunnerSelectionAfterMutation<T extends RunnerSelection>(
  selection: T,
  job: Pick<RunJob, "status" | "exitCode" | "action" | "package">,
): T {
  if (job.status !== "completed" || job.exitCode !== 0 || job.action === "script") {
    return selection
  }
  if (
    job.action === "update_many"
    || job.action === "update_all"
    || job.action === "audit_fix"
    || job.action === "install_all"
    || job.action === "ci"
  ) {
    if (selection.action === "update_many" || selection.packages !== undefined) {
      return { ...selection, packages: [] }
    }
    return selection
  }
  if (job.action === "update_one" || job.action === "upgrade_one" || job.action === "uninstall_one") {
    const mutatedPackage = job.package
    if (!mutatedPackage) return selection
    let next: T | null = null
    if (Array.isArray(selection.packages) && selection.packages.includes(mutatedPackage)) {
      next = {
        ...selection,
        packages: selection.packages.filter(item => item !== mutatedPackage),
      }
    }
    if (
      job.action === "uninstall_one"
      && selection.action === "uninstall_one"
      && selection.package === mutatedPackage
    ) {
      next = { ...(next ?? selection), package: "" }
    }
    return next ?? selection
  }
  return selection
}

export type AutoProjectAnalysisDecision = "noop" | "wait" | "consume_only" | "start"

export function shouldAutoRecheckProjectAfterMutation(
  job: Pick<RunJob, "requestPath" | "path" | "status" | "exitCode" | "gateHeld" | "action">,
  requestPath: string,
  canonicalPath?: string | null,
): boolean {
  if (
    job.status !== "completed"
    || job.exitCode !== 0
    || job.gateHeld
    || job.action === "script"
  ) {
    return false
  }
  const targets = [requestPath, canonicalPath]
    .filter((value): value is string => typeof value === "string" && value.length > 0)
    .map(value => value.toLowerCase())
  const jobTargets = [job.requestPath, job.path].map(value => value.toLowerCase())
  return jobTargets.some(target => targets.includes(target))
}

export function decideAutoProjectAnalysisAction({
  autoRecheckJobId,
  lastConsumedJobId,
  hasLocal,
  blocked,
  busy,
  refreshing,
  runnerBusy,
}: {
  autoRecheckJobId: string | null
  lastConsumedJobId: string | null
  hasLocal: boolean
  blocked: boolean
  busy: boolean
  refreshing: boolean
  runnerBusy: boolean
}): AutoProjectAnalysisDecision {
  if (!autoRecheckJobId || autoRecheckJobId === lastConsumedJobId) return "noop"
  if (!hasLocal || refreshing || runnerBusy) return "wait"
  if (blocked || busy) return "consume_only"
  return "start"
}
