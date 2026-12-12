"use client"

import { AlertTriangleIcon, CheckIcon, CircleIcon, HardDriveIcon } from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useEffect, useMemo, useRef, useState, useTransition } from "react"
import type { ReactNode } from "react"
import { useFormatter, useTranslations } from "next-intl"
import { toast } from "sonner"

import { DiskSize } from "@/components/features/disk-usage/disk-usage-items"
import { ProjectNodeRuntimeCard } from "@/components/features/node-runtime/project-node-runtime-card"
import { ProjectManagerPanel } from "@/components/features/package-managers/project-manager-panel"
import { ProjectAdvisories } from "@/components/features/project-detail/project-advisories"
import { ProjectDependencies } from "@/components/features/project-detail/project-dependencies"
import { ProjectDetailHeader } from "@/components/features/project-detail/project-detail-header"
import { ProjectDriftBanner } from "@/components/features/project-detail/project-drift-banner"
import { ProjectErrorMessage } from "@/components/features/project-detail/project-error-message"
import { ProjectScripts } from "@/components/features/project-detail/project-scripts"
import { DisabledTooltip } from "@/components/shared/disabled-tooltip"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { useDateFormat } from "@/hooks/use-date-format"
import { useNavigationContinuity, useRouteScrollContinuity } from "@/hooks/use-navigation-continuity"
import { useProjectAnalysis } from "@/hooks/use-project-analysis"
import type { AnalysisSection, ProjectAnalysisJob, ProjectDetail, RunnerContext } from "@/lib/api/types"
import { diskUsageHref } from "@/lib/disk-usage/disk-usage-list"
import type { RunnerSelection } from "@/lib/npm-runner/runner-policy"
import type { DEPENDENCY_STATUS_FILTERS } from "@/lib/projects/detail-filters"

type DependencyStatusFilter = (typeof DEPENDENCY_STATUS_FILTERS)[number]
import { projectAnalysisStatusKey, projectAuditIsClean, projectDetailHref } from "@/lib/projects/project-detail-list"
import { resolveProjectDriftState } from "@/lib/projects/project-drift"
import { analysisProgressPercent, computeProjectDetailMetrics } from "@/lib/projects/project-metrics"
import { decideAutoProjectAnalysisAction } from "@/lib/projects/project-runner-handoff"
import { projectAnalysisDisabledReason } from "@/lib/ui/disabled-reasons"
import { appendReturnContext, makeViewStateKey } from "@/lib/ui/navigation-targets"
import { revealRegion } from "@/lib/ui/reveal-region"

export { ProjectErrorMessage }

interface ProjectAnalysisMemorySnapshot {
  job: ProjectAnalysisJob
  scanId: string
  inputHash: string
}

function ProjectSectionStatus({ title, section, progress }: {
  title: string
  section: AnalysisSection<unknown>
  progress: string
}) {
  const t = useTranslations("projectDetail")
  const complete = section.state === "complete"
  return (
    <div className="min-w-0 space-y-2 rounded-md border border-border bg-background p-4 text-body-sm [overflow-wrap:anywhere]">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold text-foreground">{title}</h3>
        <span className="inline-flex items-center gap-1 text-caption font-medium text-muted-foreground">
          {complete ? <CheckIcon aria-hidden="true" className="size-3.5" /> : <CircleIcon aria-hidden="true" className="size-3.5" />}
          {t(`sections.${section.state}`)}
        </span>
      </div>
      <p className="text-caption text-muted-foreground">{progress}</p>
      {section.failureCode ? <ProjectErrorMessage code={section.failureCode} tone="destructive" /> : null}
      {section.warningCodes.filter(code => code !== section.failureCode).map(code => <ProjectErrorMessage key={code} code={code} />)}
    </div>
  )
}

export function ProjectDetailPanel({
  path = "",
  detail,
  detailError,
  contextError = null,
  hasScannedProject = false,
  scanFinishedAt = null,
  backHref = "/",
  runner,
  runnerBusy,
  runnerContext = null,
  mutationGeneration = 0,
  autoRecheckJobId = null,
  detailRefreshing = false,
  onSelectRunnerAction,
  onOpenDiskTab,
  active = true,
}: {
  path?: string
  detail: ProjectDetail | null
  detailError: string | null
  contextError?: string | null
  hasScannedProject?: boolean
  scanFinishedAt?: string | null
  backHref?: string
  runner: ReactNode
  runnerBusy: boolean
  runnerContext?: RunnerContext | null
  mutationGeneration?: number
  autoRecheckJobId?: string | null
  detailRefreshing?: boolean
  onSelectRunnerAction?: (selection: Omit<RunnerSelection, "consoleShell">, focusTarget?: "run" | "package") => void
  onOpenDiskTab?: () => void
  active?: boolean
}) {
  const t = useTranslations("projectDetail")
  const tDisabled = useTranslations("disabledReasons")
  const format = useFormatter()
  const { formatTimestamp } = useDateFormat()
  const router = useRouter()
  const [refreshing, beginRefresh] = useTransition()
  const [dependencyFocusRequest, setDependencyFocusRequest] = useState<{
    id: number
    statuses?: DependencyStatusFilter[]
    query?: string
  } | null>(null)
  const focusSeq = useRef(0)
  const analysisSectionRef = useRef<HTMLElement>(null)
  const dependenciesSectionRef = useRef<HTMLDivElement>(null)
  const advisoriesSectionRef = useRef<HTMLDivElement>(null)
  const scriptsSectionRef = useRef<HTMLDivElement>(null)
  const { hydrated, currentUrl, entryId, getMemorySnapshot, setMemorySnapshot } = useNavigationContinuity()
  const controller = useProjectAnalysis(detail)
  const { state, restoreSnapshot } = controller
  const local = detail ? state.detail ?? detail : null
  const job = state.job
  const analysisKey = local ? makeViewStateKey("project-analysis", local.requestPath) : null
  const scrollKey = makeViewStateKey("project-detail", local?.requestPath ?? "")

  useEffect(() => {
    if (!hydrated || !detail || detail.activeAnalysisJobId || !analysisKey) return
    if (state.phase !== "idle" || state.job !== null) return
    const record = getMemorySnapshot<ProjectAnalysisMemorySnapshot>(analysisKey)
    if (!record || record.invalid) return
    if (record.value.scanId !== detail.scanId || record.value.inputHash !== detail.inputHash) return
    restoreSnapshot(record.value.job)
  }, [analysisKey, detail, getMemorySnapshot, hydrated, restoreSnapshot, state.job, state.phase])

  useEffect(() => {
    if (!hydrated || !analysisKey || !local || !job || job.status === "running" || job.stale) return
    if (job.scanId !== local.scanId || job.inputHash !== local.inputHash) return
    const existing = getMemorySnapshot<ProjectAnalysisMemorySnapshot>(analysisKey)
    if (existing && !existing.invalid && existing.value.job === job) return
    setMemorySnapshot<ProjectAnalysisMemorySnapshot>(analysisKey, {
      job,
      scanId: local.scanId,
      inputHash: local.inputHash,
    })
  }, [analysisKey, getMemorySnapshot, hydrated, job, local, setMemorySnapshot])

  useRouteScrollContinuity({ routeKey: scrollKey, ready: true, active })

  const metrics = useMemo(
    () => (local ? computeProjectDetailMetrics(local, job) : null),
    [local, job],
  )
  const progressValue = useMemo(() => analysisProgressPercent(job), [job])

  const returnContext = { returnTo: hydrated ? currentUrl : undefined, originId: hydrated ? entryId : null }
  const busy = state.phase === "starting" || state.phase === "tracking"
  const isRefreshing = refreshing || detailRefreshing
  const blocked = local?.warnings.includes("REGISTRY_CONFIG_UNSUPPORTED")
  const startReasonKey = projectAnalysisDisabledReason({
    busy,
    refreshing: isRefreshing,
    registryBlocked: Boolean(blocked),
    runnerBusy,
  })
  const startDisabledReason = startReasonKey ? tDisabled(startReasonKey) : null
  const refreshDisabledReason = busy ? tDisabled("analysisRunning") : isRefreshing ? tDisabled("refreshing") : null
  const cancelDisabledReason = state.phase === "tracking" && state.cancelPending ? tDisabled("stopping") : null
  const previous = job !== null && (state.phase === "starting" || state.startUnknown
    || (state.phase === "tracking" && state.jobId !== job.jobId))
  const differentInputs = job !== null && local !== null && (job.inputHash !== local.inputHash || job.scanId !== local.scanId)
  const conflict = state.error?.conflict
  const driftState = resolveProjectDriftState({
    detailLoaded: Boolean(detail),
    detailError,
    contextError,
    hasScannedProject,
  })

  const consumedAutoRecheckRef = useRef<string | null>(null)
  const requestPath = local?.requestPath ?? null
  const { start: startAnalysis } = controller
  useEffect(() => {
    const decision = decideAutoProjectAnalysisAction({
      autoRecheckJobId,
      lastConsumedJobId: consumedAutoRecheckRef.current,
      hasLocal: requestPath !== null,
      blocked: Boolean(blocked),
      busy,
      refreshing: isRefreshing,
      runnerBusy,
    })
    if (decision === "noop" || decision === "wait") return
    consumedAutoRecheckRef.current = autoRecheckJobId
    if (decision === "start" && requestPath) {
      toast.info(t("analysis.autoRecheckToast"))
      void startAnalysis(requestPath)
    }
  }, [autoRecheckJobId, blocked, busy, isRefreshing, requestPath, runnerBusy, startAnalysis, t])

  function scrollToSection(node: HTMLElement | null) {
    revealRegion(node, { reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches })
  }

  function startOnlineAnalysis(reveal = false) {
    if (!local || busy || isRefreshing || blocked || runnerBusy) return
    if (reveal) scrollToSection(analysisSectionRef.current)
    void controller.start(local.requestPath)
  }

  return (
    <div className="flex min-w-0 flex-col gap-6">
      {local && metrics ? (
        <>
          <ProjectDetailHeader
            detail={local}
            job={job}
            metrics={metrics}
            renderWarning={(code) => <ProjectErrorMessage code={code} />}
            analysisDisabledReason={startDisabledReason}
            analysisBusy={busy}
            onStartAnalysis={() => startOnlineAnalysis(true)}
            onInspectDependencies={() => scrollToSection(dependenciesSectionRef.current)}
            onInspectOutdated={() => {
              focusSeq.current += 1
              setDependencyFocusRequest({
                id: focusSeq.current,
                statuses: metrics.outdatedCount && metrics.outdatedCount > 0 ? ["outdated"] : [],
                query: "",
              })
              scrollToSection(dependenciesSectionRef.current)
            }}
            onInspectAdvisories={() => scrollToSection(advisoriesSectionRef.current)}
            onInspectScripts={() => scrollToSection(scriptsSectionRef.current)}
          />

          <ProjectManagerPanel path={local.requestPath} />

          <ProjectNodeRuntimeCard path={local.requestPath} />
        </>
      ) : driftState.isDriftBlocked ? (
        <ProjectDriftBanner
          path={path}
          errorCode={driftState.primaryCode ?? "PROJECT_NOT_SCANNED"}
          scanFinishedAt={scanFinishedAt}
          backHref={backHref}
        />
      ) : (
        <div role="alert" className="rounded-md border border-destructive/40 bg-card p-4 text-body-sm">
          <ProjectErrorMessage code={detailError ?? "UNKNOWN"} tone="destructive" />
        </div>
      )}

      {!driftState.hideRunner ? runner : null}

      {local ? (
        <>
          <section
            id="project-analysis-section"
            ref={analysisSectionRef}
            tabIndex={-1}
            className="min-w-0 scroll-mt-24 space-y-4 rounded-md border border-border bg-card p-4 text-card-foreground focus-ring md:p-6"
            aria-label={t("analysis.start")}
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
              <div className="space-y-1">
                <h2 className="text-heading-md">{t("analysis.start")}</h2>
                <p id="project-registry-notice" className="text-caption text-muted-foreground">
                  {t("analysis.publicRegistryNotice")}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <DisabledTooltip reason={startDisabledReason}>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={busy || isRefreshing || blocked || runnerBusy}
                    aria-describedby={blocked ? "project-registry-notice project-registry-blocked" : "project-registry-notice"}
                    className="h-auto min-h-10 whitespace-normal"
                    onClick={() => { void controller.start(local.requestPath) }}
                  >
                    {t("analysis.start")}
                  </Button>
                </DisabledTooltip>
                <DisabledTooltip reason={refreshDisabledReason}>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy || isRefreshing}
                    className="h-auto min-h-10 whitespace-normal"
                    onClick={() => beginRefresh(() => router.refresh())}
                  >
                    {t(isRefreshing ? "analysis.refreshing" : "analysis.refresh")}
                  </Button>
                </DisabledTooltip>
                {state.phase === "tracking" ? (
                  <DisabledTooltip reason={cancelDisabledReason}>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={state.cancelPending}
                      className="h-auto min-h-10 whitespace-normal"
                      onClick={() => { void controller.cancel() }}
                    >
                      {t(state.cancelPending ? "analysis.cancelling" : "analysis.cancel")}
                    </Button>
                  </DisabledTooltip>
                ) : null}
                {state.phase === "tracking" && state.pollError !== null && !state.cancelPending ? (
                  <Button
                    type="button"
                    variant="secondary"
                    className="h-auto min-h-10 whitespace-normal"
                    onClick={() => controller.retryPoll()}
                  >
                    {t("analysis.retryPoll")}
                  </Button>
                ) : null}
              </div>
            </div>

            {blocked ? (
              <div id="project-registry-blocked" className="rounded-md border border-warning/40 bg-warning-soft px-3.5 py-2.5 text-body-sm">
                <ProjectErrorMessage code="REGISTRY_CONFIG_UNSUPPORTED" />
              </div>
            ) : null}

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-body-sm">
                <p aria-live="polite" aria-atomic="true" className="font-medium text-foreground">
                  <CircleIcon aria-hidden="true" className="mr-1.5 inline size-3.5" />
                  {t(projectAnalysisStatusKey(state))}
                  {job && !previous && job.status === "running" ? ` · ${t(`phases.${job.phase}`)}` : null}
                </p>
                {progressValue !== null ? (
                  <span className="text-caption font-medium tabular-nums text-muted-foreground">
                    {format.number(progressValue)}%
                  </span>
                ) : null}
              </div>
              {progressValue !== null ? (
                <Progress value={progressValue} aria-label={t("analysis.progressLabel")} />
              ) : null}
              <p className="text-caption text-muted-foreground">{t("analysis.continues")}</p>
            </div>

            {state.error ? (
              <div role="alert" className="min-w-0 space-y-3 rounded-md border border-destructive/40 bg-card p-4 text-body-sm">
                <ProjectErrorMessage code={conflict ? "ANALYSIS_RUNNING" : state.error.code} tone={conflict ? "warning" : "destructive"} />
                {conflict ? (
                  <>
                    <p className="font-mono [overflow-wrap:anywhere]">{conflict.path}</p>
                    <Link
                      href={appendReturnContext(projectDetailHref(conflict.path), returnContext)}
                      prefetch={false}
                      className="inline-block rounded-sm text-ink-soft underline focus-ring"
                    >
                      {t("analysis.follow")}
                    </Link>
                  </>
                ) : null}
              </div>
            ) : null}

            {job ? (
              <div className="min-w-0 space-y-4 border-t border-border/60 pt-4 text-body-sm">
                {previous || job.partial || job.stale || differentInputs ? (
                  <div className="space-y-1.5 rounded-md border border-warning/40 bg-warning-soft px-3.5 py-2.5 font-medium text-warning">
                    {previous ? <p><AlertTriangleIcon aria-hidden="true" className="mr-1.5 inline size-4" />{t("analysis.previous")}</p> : null}
                    {job.partial ? <p><AlertTriangleIcon aria-hidden="true" className="mr-1.5 inline size-4" />{t("analysis.partial")}</p> : null}
                    {job.stale || differentInputs ? <p><AlertTriangleIcon aria-hidden="true" className="mr-1.5 inline size-4" />{t("analysis.stale")}</p> : null}
                  </div>
                ) : null}
                {!previous && !differentInputs && projectAuditIsClean(job) ? (
                  <p className="font-medium text-foreground">
                    <CheckIcon aria-hidden="true" className="mr-1 inline size-4" />
                    {t("analysis.clean")}
                  </p>
                ) : null}
                <div className="flex flex-wrap gap-x-6 gap-y-1.5 text-caption text-muted-foreground">
                  <p>
                    {t("analysis.startedAt")}{" "}
                    <time dateTime={job.startedAt} className="text-foreground">
                      {formatTimestamp(job.startedAt)}
                    </time>
                  </p>
                  {job.finishedAt !== null ? (
                    <p>
                      {t("analysis.finishedAt")}{" "}
                      <time dateTime={job.finishedAt} className="text-foreground">
                        {formatTimestamp(job.finishedAt)}
                      </time>
                    </p>
                  ) : null}
                  {job.checkedAt !== null ? (
                    <p>
                      {t("analysis.checkedAt")}{" "}
                      <time dateTime={job.checkedAt} className="text-foreground">
                        {formatTimestamp(job.checkedAt)}
                      </time>
                    </p>
                  ) : null}
                </div>
                <p className="text-caption text-muted-foreground">{t("analysis.historical")}</p>
                {job.failureCode ? <ProjectErrorMessage code={job.failureCode} tone="destructive" /> : null}
                {job.warningCodes
                  .filter(code => code !== job.failureCode
                    && !job.outdated.warningCodes.includes(code)
                    && !job.audit.warningCodes.includes(code))
                  .map(code => <ProjectErrorMessage key={code} code={code} />)}
                <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                  <ProjectSectionStatus
                    title={t("dependencies.title")}
                    section={job.outdated}
                    progress={t("analysis.progress", {
                      formattedChecked: format.number(job.outdated.checkedCount),
                      formattedTotal: job.outdated.totalCount === null
                        ? t("analysis.unknownTotal")
                        : format.number(job.outdated.totalCount),
                    })}
                  />
                  {/* Audit counts versions checked; its totalCount counts findings, so the two never pair. */}
                  <ProjectSectionStatus
                    title={t("audit.title")}
                    section={job.audit}
                    progress={t("audit.checkedVersions", {
                      count: job.audit.checkedCount,
                      formattedCount: format.number(job.audit.checkedCount),
                    })}
                  />
                </div>
              </div>
            ) : null}
          </section>

          <div ref={dependenciesSectionRef} tabIndex={-1} className="min-w-0 scroll-mt-24 rounded-sm focus-ring">
            <ProjectDependencies
              dependencies={local.dependencies}
              job={job}
              resourceKey={local.requestPath}
              inputHash={local.inputHash}
              scanId={local.scanId}
              mutationGeneration={mutationGeneration}
              analysisStale={previous || Boolean(job?.stale) || differentInputs}
              runnerContext={runnerContext}
              contextError={contextError}
              runnerBusy={runnerBusy}
              focusRequest={dependencyFocusRequest}
              onSelectRunnerAction={onSelectRunnerAction}
            />
          </div>

          <div ref={advisoriesSectionRef} tabIndex={-1} className="min-w-0 scroll-mt-24 rounded-sm focus-ring">
            {job ? (
              <ProjectAdvisories
                items={job.audit.items}
                resourceKey={local.requestPath}
                declaredDependencies={local.dependencies}
                runnerContext={runnerContext}
                contextError={contextError}
                runnerBusy={runnerBusy}
                onSelectRunnerAction={onSelectRunnerAction}
                onFocusDependency={(name) => {
                  focusSeq.current += 1
                  setDependencyFocusRequest({ id: focusSeq.current, statuses: [], query: name })
                  scrollToSection(dependenciesSectionRef.current)
                }}
              />
            ) : (
              <section
                id="project-advisories"
                className="space-y-3 rounded-md border border-border bg-card p-4 text-body-sm text-card-foreground md:p-6"
                aria-label={t("audit.title")}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="text-heading-md">{t("audit.title")}</h2>
                  <DisabledTooltip reason={startDisabledReason}>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={busy || isRefreshing || blocked || runnerBusy}
                      className="h-auto min-h-9 whitespace-normal"
                      onClick={() => startOnlineAnalysis(false)}
                    >
                      {t("audit.checkNowCta")}
                    </Button>
                  </DisabledTooltip>
                </div>
                <p className="text-muted-foreground">{t("audit.lockfileCoverage")}</p>
                <p className="text-muted-foreground">{t("audit.notInstalledState")}</p>
                <p>{t("status.idle")}</p>
              </section>
            )}
          </div>

          <div ref={scriptsSectionRef} tabIndex={-1} className="min-w-0 scroll-mt-24 rounded-sm focus-ring">
            <ProjectScripts
              scripts={local.scripts}
              resourceKey={local.requestPath}
              manager={local.manager}
              runnerContext={runnerContext}
              contextError={contextError}
              runnerBusy={runnerBusy}
              onSelectRunnerAction={onSelectRunnerAction}
            />
          </div>

          <section
            className="min-w-0 space-y-3 rounded-md border border-border bg-card p-4 text-body-sm text-card-foreground md:p-6"
            aria-label={t("diskUsage.title")}
          >
            <h2 className="text-heading-md">{t("diskUsage.title")}</h2>
            {local.diskUsage !== null ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <p className="font-medium text-foreground">
                    {local.diskUsage.sizeBytes === 0
                      ? t("diskUsage.empty")
                      : <>{t("diskUsage.cached")}: <DiskSize bytes={local.diskUsage.sizeBytes} /></>}
                  </p>
                  <p className="text-caption text-muted-foreground">
                    {t("diskUsage.measuredAt")}{" "}
                    <time dateTime={local.diskUsage.measuredAt}>
                      {formatTimestamp(local.diskUsage.measuredAt)}
                    </time>
                  </p>
                </div>
                {onOpenDiskTab ? (
                  <Button type="button" variant="secondary" size="sm" onClick={onOpenDiskTab}>
                    <HardDriveIcon data-icon="inline-start" aria-hidden="true" />
                    {t("diskUsage.view")}
                  </Button>
                ) : (
                  <Button asChild variant="secondary" size="sm">
                    <Link
                      href={appendReturnContext(diskUsageHref(`${local.requestPath.replace(/[\\/]+$/, "")}/node_modules`, "packages"), returnContext)}
                      prefetch={false}
                    >
                      <HardDriveIcon data-icon="inline-start" aria-hidden="true" />
                      {t("diskUsage.view")}
                    </Link>
                  </Button>
                )}
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-muted-foreground">{t("diskUsage.unknown")}</p>
                {onOpenDiskTab ? (
                  <Button type="button" variant="secondary" size="sm" onClick={onOpenDiskTab}>
                    <HardDriveIcon data-icon="inline-start" aria-hidden="true" />
                    {t("diskUsage.view")}
                  </Button>
                ) : (
                  <Button asChild variant="secondary" size="sm">
                    <Link
                      href={appendReturnContext(diskUsageHref(`${local.requestPath.replace(/[\\/]+$/, "")}/node_modules`, "packages"), returnContext)}
                      prefetch={false}
                    >
                      <HardDriveIcon data-icon="inline-start" aria-hidden="true" />
                      {t("diskUsage.view")}
                    </Link>
                  </Button>
                )}
              </div>
            )}
          </section>
        </>
      ) : null}
    </div>
  )
}
