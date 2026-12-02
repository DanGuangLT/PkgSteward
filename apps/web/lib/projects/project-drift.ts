import { isDriftErrorCode } from "../api/error-reason.ts"

export interface ProjectDriftInput {
  detailLoaded: boolean
  detailError: string | null
  contextError: string | null
  hasScannedProject: boolean
}

export interface ProjectDriftState {
  isDriftBlocked: boolean
  primaryCode: string | null
  hideRunner: boolean
  lockDestructiveTabs: boolean
}

/**
 * Classifies whether a project detail / runner context load failed due to filesystem drift
 * rather than transient transport errors, and gates runner/destructive tabs accordingly.
 */
export function resolveProjectDriftState({
  detailLoaded,
  detailError,
  contextError,
  hasScannedProject,
}: ProjectDriftInput): ProjectDriftState {
  void hasScannedProject
  const detailDrift = isDriftErrorCode(detailError) ? detailError : null
  const contextDrift = isDriftErrorCode(contextError) ? contextError : null
  const isDriftBlocked = !detailLoaded && (detailDrift !== null || contextDrift !== null)
  const hideRunner = !detailLoaded || contextDrift !== null
  const lockDestructiveTabs = isDriftBlocked
  const primaryCode = detailDrift ?? contextDrift ?? detailError ?? contextError

  return {
    isDriftBlocked,
    primaryCode,
    hideRunner,
    lockDestructiveTabs,
  }
}
