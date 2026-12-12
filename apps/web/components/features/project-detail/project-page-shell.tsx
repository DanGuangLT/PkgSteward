"use client"

import { useRouter } from "next/navigation"
import { useCallback, useRef, useState, useTransition } from "react"
import { useTranslations } from "next-intl"
import { toast } from "sonner"

import { DiskUsagePanel } from "@/components/features/disk-usage/disk-usage-panel"
import { FilesPanel } from "@/components/features/file-ops/files-panel"
import { NpmRunnerPanel } from "@/components/features/npm-runner/npm-runner-panel"
import { ProjectDetailPanel } from "@/components/features/project-detail/project-detail-panel"
import { ProjectDriftBanner } from "@/components/features/project-detail/project-drift-banner"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useNavigationContinuity, useViewState } from "@/hooks/use-navigation-continuity"
import { useNpmRunner } from "@/hooks/use-npm-runner"
import type { DiskUsageActiveJob, ProjectDetail, RunJob, RunnerContext, ScannedProject } from "@/lib/api/types"
import { runnerDisplay } from "@/lib/npm-runner/runner-display"
import type { RunnerSelection } from "@/lib/npm-runner/runner-policy"
import { resolveProjectDriftState } from "@/lib/projects/project-drift"
import { reconcileRunnerSelectionAfterMutation, shouldAutoRecheckProjectAfterMutation } from "@/lib/projects/project-runner-handoff"
import {
  PROJECT_DETAIL_TABS,
  makeViewStateKey,
  projectDetailTabCodec,
  type ProjectDetailTab,
} from "@/lib/ui/navigation-targets"
import { revealRegion } from "@/lib/ui/reveal-region"
import type messages from "@/messages/vi.json"

export function ProjectPageShell({
  path,
  detail,
  detailError,
  context,
  contextError,
  scannedProject,
  scannedProjects = [],
  activeDiskJob,
  scanFinishedAt = null,
  backHref = "/",
}: {
  path: string
  detail: ProjectDetail | null
  detailError: string | null
  context: RunnerContext | null
  contextError: string | null
  scannedProject: ScannedProject | null
  scannedProjects?: readonly ScannedProject[]
  activeDiskJob: DiskUsageActiveJob | null
  scanFinishedAt?: string | null
  backHref?: string
}) {
  const t = useTranslations("projectDetail")
  const tRunner = useTranslations("npmRunner")
  const router = useRouter()
  const [refreshPending, startTransition] = useTransition()
  const { flushScroll } = useNavigationContinuity()
  const [activeTab, setActiveTab] = useViewState<ProjectDetailTab>(
    makeViewStateKey("project-detail-tab", path),
    projectDetailTabCodec,
    "overview",
  )
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<ProjectDetailTab>>(() => new Set(["overview"]))
  const [actionSelection, setActionSelection] = useState<Omit<RunnerSelection, "consoleShell">>(() => (
    context?.workspace?.kind === "leaf" ? { action: "script" } : { action: "install_all" }
  ))
  const [mutationGeneration, setMutationGeneration] = useState(0)
  const [autoRecheckJobId, setAutoRecheckJobId] = useState<string | null>(null)
  const runnerSectionRef = useRef<HTMLElement>(null)
  const runnerPackageInputRef = useRef<HTMLInputElement>(null)
  const runnerRunButtonRef = useRef<HTMLButtonElement>(null)
  const detailPath = detail?.path
  const onMutated = useCallback((job: RunJob) => {
    if (shouldAutoRecheckProjectAfterMutation(job, path, detailPath)) {
      setActionSelection(prev => reconcileRunnerSelectionAfterMutation(prev, job))
      setMutationGeneration(n => n + 1)
      setAutoRecheckJobId(job.jobId)
    }
    startTransition(() => router.refresh())
  }, [detailPath, path, router])
  const controller = useNpmRunner(context, path, onMutated)
  const runner = (
    <NpmRunnerPanel
      sectionRef={runnerSectionRef}
      controller={controller}
      contextError={contextError}
      selection={actionSelection}
      onSelectionChange={setActionSelection}
      packageInputRef={runnerPackageInputRef}
      runButtonRef={runnerRunButtonRef}
    />
  )
  const { busy } = runnerDisplay(controller.state, { action: "install_all" }, contextError)
  const driftState = resolveProjectDriftState({
    detailLoaded: Boolean(detail),
    detailError,
    contextError,
    hasScannedProject: Boolean(scannedProject),
  })

  const diskInitialPath = scannedProject?.nodeModules.exists ? scannedProject.nodeModules.path : path
  const diskInitialView = scannedProject?.nodeModules.exists ? "packages" : "directory"

  function handleTabChange(value: string) {
    const next = PROJECT_DETAIL_TABS.find((tab) => tab === value)
    if (!next || next === activeTab) return
    flushScroll()
    setVisitedTabs((prev) => {
      const updated = new Set(prev)
      updated.add(activeTab)
      updated.add(next)
      return updated
    })
    setActiveTab(next)
  }

  function handleSelectRunnerAction(
    next: Omit<RunnerSelection, "consoleShell">,
    focusTarget: "run" | "package" = "run",
  ) {
    setActionSelection(next)
    if (activeTab !== "overview") {
      handleTabChange("overview")
    }
    const actionKey = `actions.${next.action}` as `actions.${keyof typeof messages.npmRunner.actions}`
    const actionLabel = tRunner.has(actionKey) ? tRunner(actionKey) : next.action
    toast.info(tRunner("form.handoffToast", { action: actionLabel }))
    window.requestAnimationFrame(() => {
      const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches
      const targetEl =
        focusTarget === "package"
          ? runnerPackageInputRef.current
          : runnerRunButtonRef.current && !runnerRunButtonRef.current.disabled
            ? runnerRunButtonRef.current
            : runnerSectionRef.current
      revealRegion(targetEl ?? runnerSectionRef.current, { reducedMotion })
    })
  }

  const driftBanner = (
    <ProjectDriftBanner
      path={path}
      errorCode={driftState.primaryCode ?? "PROJECT_NOT_SCANNED"}
      scanFinishedAt={scanFinishedAt}
      backHref={backHref}
    />
  )

  return (
    <Tabs value={activeTab} onValueChange={handleTabChange} className="min-w-0 gap-6">
      <TabsList aria-label={t("tabs.label")} className="max-w-full justify-start overflow-x-auto">
        <TabsTrigger value="overview" className="flex-none px-4">{t("tabs.overview")}</TabsTrigger>
        <TabsTrigger value="files" className="flex-none px-4">{t("tabs.files")}</TabsTrigger>
        <TabsTrigger value="disk" className="flex-none px-4">{t("tabs.diskUsage")}</TabsTrigger>
      </TabsList>
      <TabsContent value="overview" forceMount className="min-w-0 data-[state=inactive]:hidden">
        {activeTab === "overview" || visitedTabs.has("overview") ? (
          <ProjectDetailPanel
            path={path}
            detail={detail}
            detailError={detailError}
            contextError={contextError}
            hasScannedProject={Boolean(scannedProject)}
            scanFinishedAt={scanFinishedAt}
            backHref={backHref}
            runnerBusy={busy}
            runner={runner}
            runnerContext={controller.state.context}
            mutationGeneration={mutationGeneration}
            autoRecheckJobId={autoRecheckJobId}
            detailRefreshing={refreshPending}
            onSelectRunnerAction={handleSelectRunnerAction}
            onOpenDiskTab={() => handleTabChange("disk")}
            active={activeTab === "overview"}
          />
        ) : null}
      </TabsContent>
      <TabsContent value="files" forceMount className="min-w-0 data-[state=inactive]:hidden">
        {activeTab === "files" || visitedTabs.has("files") ? (
          driftState.lockDestructiveTabs ? driftBanner : scannedProject ? (
            <FilesPanel project={scannedProject} embedded active={activeTab === "files"} />
          ) : (
            <div className="min-w-0 space-y-2 rounded-md border border-border bg-card p-4 text-body-sm text-card-foreground md:p-6">
              <h2 className="text-heading-md">{t("tabs.filesUnavailableTitle")}</h2>
              <p className="text-muted-foreground">{t("tabs.filesUnavailable")}</p>
            </div>
          )
        ) : null}
      </TabsContent>
      <TabsContent value="disk" forceMount className="min-w-0 data-[state=inactive]:hidden">
        {activeTab === "disk" || visitedTabs.has("disk") ? (
          driftState.lockDestructiveTabs ? driftBanner : (
            <DiskUsagePanel
              initialPath={diskInitialPath}
              initialView={diskInitialView}
              hasExplicitPath
              hasExplicitView
              scannedProjects={scannedProjects}
              hasScan={scannedProjects.length > 0}
              activeJob={activeDiskJob}
              embedded
              active={activeTab === "disk"}
            />
          )
        ) : null}
      </TabsContent>
    </Tabs>
  )
}
