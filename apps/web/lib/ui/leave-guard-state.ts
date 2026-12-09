import type { DiskUiState } from "@/lib/disk-usage/disk-usage-policy"
import type { GlobalState } from "@/lib/global-packages/global-session"
import type { PmState } from "@/lib/package-managers/pm-session"
import type { ProjectAnalysisState } from "@/lib/projects/project-analysis-policy"

function isJobPhaseActive(phase: string): boolean {
  return phase === "starting" || phase === "tracking"
}

/** True while a global-packages mutation/read is in flight or an unconfirmed preview dialog is open. */
export function isGlobalPackagesLeaveGuardActive(
  state: Pick<GlobalState, "phase"> & { form: { preview: unknown | null } },
): boolean {
  return isJobPhaseActive(state.phase) || state.form.preview !== null
}

/** True while a package-manager version job is in flight or an unconfirmed pin preview dialog is open. */
export function isPackageManagersLeaveGuardActive(
  state: Pick<PmState, "phase"> & { form: { preview: unknown | null } },
): boolean {
  return isJobPhaseActive(state.phase) || state.form.preview !== null
}

/** True while an online dependency/vulnerability analysis job is starting or running. */
export function isProjectAnalysisLeaveGuardActive(
  state: Pick<ProjectAnalysisState, "phase">,
): boolean {
  return isJobPhaseActive(state.phase)
}

/** True while a disk-usage measurement job is starting or running. */
export function isDiskUsageLeaveGuardActive(
  state: Pick<DiskUiState, "phase">,
): boolean {
  return isJobPhaseActive(state.phase)
}
