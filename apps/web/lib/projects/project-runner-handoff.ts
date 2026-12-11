import type {
  ProjectAdvisory,
  ProjectAnalysisJob,
  ProjectDependency,
  ProjectManager,
  RunnerContext,
} from "@/lib/api/types"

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

export function selectOutdatedBatchNames(
  dependencies: readonly Pick<ProjectDependency, "name">[],
  job: Pick<ProjectAnalysisJob, "outdated"> | null,
  limit = 50,
): string[] {
  if (!job || limit <= 0) return []
  const outdated = new Set<string>()
  for (const row of job.outdated.items) {
    if (row.behindWanted === true || row.behindLatest === true) {
      outdated.add(row.name)
    }
  }
  const result: string[] = []
  for (const dependency of dependencies) {
    if (!outdated.has(dependency.name)) continue
    result.push(dependency.name)
    if (result.length >= limit) break
  }
  return result
}
