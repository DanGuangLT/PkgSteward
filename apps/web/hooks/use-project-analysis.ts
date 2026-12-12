"use client"

import { useCallback, useEffect, useRef, useState } from "react"

import { useNavigationLeaveGuard } from "@/hooks/use-navigation-leave-guard"
import { cancelBrowserProjectAnalysis, pollBrowserProjectAnalysis, startBrowserProjectAnalysis } from "@/lib/api/projects/projects-browser"
import type { ProjectAnalysisJob, ProjectDetail } from "@/lib/api/types"
import { initialAnalysisState } from "@/lib/projects/project-analysis-policy"
import { createProjectAnalysisSession } from "@/lib/projects/project-analysis-session"
import type { ProjectAnalysisSession } from "@/lib/projects/project-analysis-session"
import { isProjectAnalysisLeaveGuardActive } from "@/lib/ui/leave-guard-state"

export function useProjectAnalysis(detail: ProjectDetail | null, initialSnapshot: ProjectAnalysisJob | null = null) {
  const [state, setState] = useState(() => initialAnalysisState(detail))
  useNavigationLeaveGuard(isProjectAnalysisLeaveGuardActive(state))
  const initialDetail = useRef(detail)
  const initialJobRef = useRef(initialSnapshot)
  const session = useRef<ProjectAnalysisSession | null>(null)

  useEffect(() => {
    const current = createProjectAnalysisSession({
      initialDetail: initialDetail.current,
      api: { start: startBrowserProjectAnalysis, get: pollBrowserProjectAnalysis, cancel: cancelBrowserProjectAnalysis },
      clock: { setTimeout: (callback, delay) => window.setTimeout(callback, delay), clearTimeout: id => window.clearTimeout(id) },
      visibility: {
        isVisible: () => document.visibilityState === "visible",
        subscribe(callback) {
          document.addEventListener("visibilitychange", callback)
          return () => document.removeEventListener("visibilitychange", callback)
        },
      },
      onChange: setState,
    })
    session.current = current
    if (initialJobRef.current) {
      current.restoreSnapshot(initialJobRef.current)
      initialJobRef.current = null
    }
    return () => { current.dispose(); session.current = null }
  }, [])

  useEffect(() => { session.current?.refresh(detail) }, [detail])

  useEffect(() => {
    if (state.phase !== "idle" || !detail || state.detail === detail) return
    session.current?.refresh(detail)
  }, [detail, state.detail, state.phase])

  const start = useCallback((path: string) => session.current?.start(path) ?? Promise.resolve(), [])
  const cancel = useCallback(() => session.current?.cancel() ?? Promise.resolve(), [])
  const retryPoll = useCallback(() => session.current?.retryPoll(), [])
  const refresh = useCallback((next: ProjectDetail) => session.current?.refresh(next), [])
  const restoreSnapshot = useCallback((job: ProjectAnalysisJob) => session.current?.restoreSnapshot(job) ?? false, [])

  return { state, start, cancel, retryPoll, refresh, restoreSnapshot }
}
