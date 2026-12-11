"use client"

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { AlertTriangleIcon, RefreshCwIcon, SearchCheckIcon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"

import { GlobalManagerKpiStrip } from "@/components/features/global-packages/global-manager-kpi-strip"
import { GlobalPackageInstallCard } from "@/components/features/global-packages/global-package-install-card"
import { GlobalPackagesList } from "@/components/features/global-packages/global-packages-list"
import { GlobalPackagePreview } from "@/components/features/global-packages/global-package-preview"
import { GlobalActionLabel, GlobalCodeMessage, GlobalPackageJob } from "@/components/features/global-packages/global-package-job"
import { NpmVersionCard } from "@/components/features/global-packages/npm-version-card"
import { DisabledTooltip } from "@/components/shared/disabled-tooltip"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useDateFormat } from "@/hooks/use-date-format"
import { useGlobalPackages } from "@/hooks/use-global-packages"
import { useViewState } from "@/hooks/use-navigation-continuity"
import { checkBrowserGlobalOutdated } from "@/lib/api/global-packages/global-packages-browser"
import { GLOBAL_DISCOVERY, globalDiscoveryCodec } from "@/lib/global-packages/discovery"
import { computeGlobalManagerMetrics } from "@/lib/global-packages/global-metrics"
import { indexGlobalOutdatedItems, toggleGlobalKpiStatuses } from "@/lib/global-packages/global-outdated"
import { globalActionPending } from "@/lib/global-packages/global-session"
import { globalError, type GlobalJob, type GlobalManager, type GlobalManagerInventory, type GlobalOutdatedItem, type GlobalOutdatedResult, type GlobalSnapshot } from "@/lib/global-packages/global-types"
import { isRunActive } from "@/lib/npm-runner/runner-policy"
import type { GlobalSelection } from "@/lib/global-packages/global-preview-form"
import { makeViewStateKey } from "@/lib/ui/navigation-targets"
import { revealRegion } from "@/lib/ui/reveal-region"

export type GlobalController = ReturnType<typeof useGlobalPackages>

// The session refreshes inventory after success; retain the displayed rows after failure.
const retainInventory = () => {}

function GlobalManagerTabContent({
  inventory,
  controller,
  blocked,
  outdatedResult,
  outdatedError,
  outdatedItems,
  onPreview,
}: {
  inventory: GlobalManagerInventory
  controller: GlobalController
  blocked: boolean
  outdatedResult: GlobalOutdatedResult | null
  outdatedError: string | null
  outdatedItems?: ReadonlyMap<string, GlobalOutdatedItem>
  onPreview(selection: GlobalSelection, trigger: HTMLButtonElement): void
}) {
  const t = useTranslations("globalPackages")
  const format = useFormatter()
  const { formatTimestamp } = useDateFormat()
  const [view, setView, reset] = useViewState(
    makeViewStateKey("global-packages", JSON.stringify([inventory.manager, inventory.globalRoot])),
    globalDiscoveryCodec,
    GLOBAL_DISCOVERY,
  )
  const managerMetrics = computeGlobalManagerMetrics(inventory)
  const outdatedCount = outdatedResult
    ? outdatedResult.items.filter(entry => entry.manager === inventory.manager && entry.behindLatest).length
    : 0
  const skipped = outdatedResult?.skippedManagers.find(entry => entry.manager === inventory.manager) ?? null

  return (
    <TabsContent value={inventory.manager} className="min-w-0 space-y-4 pt-4">
      <GlobalManagerKpiStrip
        metrics={managerMetrics}
        statuses={view.statuses}
        onFilterChange={target => setView({ ...view, statuses: toggleGlobalKpiStatuses(view.statuses, target) })}
      />

      {outdatedError ? (
        <p role="alert" className="rounded-md border border-destructive/40 bg-muted px-3.5 py-2.5 text-body-sm">
          <GlobalCodeMessage code={outdatedError} />
        </p>
      ) : null}

      {outdatedResult ? (
        <div role="status" aria-live="polite" className="rounded-md border border-border bg-muted/40 px-3.5 py-2.5 text-caption text-muted-foreground [overflow-wrap:anywhere]">
          {skipped ? (
            <span>
              {t("outdated.checkSkipped", { manager: skipped.manager })}{" "}
              <GlobalCodeMessage code={skipped.reason} />
            </span>
          ) : (
            <span>
              {t("outdated.checkedSummary", {
                total: format.number(outdatedResult.items.length),
                count: format.number(outdatedCount),
                time: formatTimestamp(outdatedResult.checkedAt),
              })}
            </span>
          )}
        </div>
      ) : null}

      {inventory.manager === "npm" ? (
        <NpmVersionCard inventory={inventory} controller={controller} blocked={blocked} onPreview={onPreview} />
      ) : null}

      <div className="min-w-0 overflow-hidden rounded-md border border-border bg-background">
        <dl className="grid min-w-0 gap-3 border-b border-border bg-muted/30 px-4 py-3 text-body-sm md:grid-cols-3">
          <div className="min-w-0 space-y-0.5">
            <dt className="text-caption text-muted-foreground">{t("managerVersion")}</dt>
            <dd className={inventory.version ? "min-w-0 font-mono font-medium text-foreground [overflow-wrap:anywhere]" : "min-w-0 text-muted-foreground"}>
              {inventory.version ?? t("unknown")}
            </dd>
          </div>
          <div className="min-w-0 space-y-0.5">
            <dt className="text-caption text-muted-foreground">{t("globalRoot")}</dt>
            <dd className={inventory.globalRoot ? "min-w-0 font-mono text-caption text-foreground [overflow-wrap:anywhere]" : "min-w-0 text-caption text-muted-foreground"}>
              {inventory.globalRoot ?? t("unknown")}
            </dd>
          </div>
          <div className="min-w-0 space-y-0.5">
            <dt className="text-caption text-muted-foreground">{t("binDir")}</dt>
            <dd className={inventory.binDir ? "min-w-0 font-mono text-caption text-foreground [overflow-wrap:anywhere]" : "min-w-0 text-caption text-muted-foreground"}>
              {inventory.binDir ?? t("unknown")}
            </dd>
          </div>
        </dl>
        <div className="min-w-0 p-4">
          {inventory.available ? (
            <GlobalPackagesList
              inventory={inventory}
              controller={controller}
              blocked={blocked}
              view={view}
              onViewChange={setView}
              onReset={reset}
              outdatedItems={outdatedItems}
              onPreview={onPreview}
            />
          ) : (
            <p className="rounded-md border border-warning/40 bg-warning-soft px-3.5 py-2.5 text-body-sm font-medium text-warning [overflow-wrap:anywhere]">
              <AlertTriangleIcon aria-hidden="true" className="mr-1.5 inline size-4" />
              {t("unavailable")} <GlobalCodeMessage code={inventory.reason ?? "UNKNOWN"} />
            </p>
          )}
        </div>
      </div>
    </TabsContent>
  )
}

export function GlobalPackagesPanel({ snapshot, latest }: { snapshot: GlobalSnapshot | null; latest: GlobalJob | null }) {
  const t = useTranslations("globalPackages")
  const tDisabled = useTranslations("disabledReasons")
  const { formatTimestamp } = useDateFormat()
  const controller = useGlobalPackages(snapshot, latest, retainInventory)
  const { state, stopPreview } = controller
  const [tab, setTab] = useState<string>(snapshot?.managers[0]?.manager ?? "npm")
  const [outdatedState, setOutdatedState] = useState<{
    snapshotRevision: string | null
    loadingManager: GlobalManager | null
    results: Partial<Record<GlobalManager, GlobalOutdatedResult>>
    errors: Partial<Record<GlobalManager, string>>
  }>({
    snapshotRevision: snapshot?.revision ?? null,
    loadingManager: null,
    results: {},
    errors: {},
  })
  const outdatedAbortRef = useRef<AbortController | null>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const restoreAfterStop = useRef(false)
  const inventoryHeadingRef = useRef<HTMLHeadingElement | null>(null)
  const jobHeadingRef = useRef<HTMLHeadingElement | null>(null)
  // The dialog can unmount before rendering the accepted job (including a fast response).
  const closeStateRef = useRef(state)
  useLayoutEffect(() => { closeStateRef.current = state }, [state])

  useEffect(() => () => {
    outdatedAbortRef.current?.abort()
  }, [])

  const managers = state.snapshot?.managers ?? []
  const availableManagers = managers.filter(item => item.available)
  const activeSnapshotRevision = state.snapshot?.revision ?? null
  const refreshingInventory = globalActionPending(state, "inventory")
  const previewPending = globalActionPending(state, "preview")
  const activeTab = (managers.some(item => item.manager === tab) ? tab : managers[0]?.manager ?? "npm") as GlobalManager
  const activeInventory = managers.find(item => item.manager === activeTab) ?? null
  const blocked = state.phase !== "idle" || state.startUnknown || state.cancelUnknown || state.cancelPending
    || state.refreshing || (state.job !== null && isRunActive(state.job))
    || state.error?.code === "RUNNING" || state.error?.code === "READERS_RUNNING"

  const currentOutdated = outdatedState.snapshotRevision === activeSnapshotRevision ? outdatedState : null
  const outdatedChecking = currentOutdated?.loadingManager !== null && currentOutdated?.loadingManager !== undefined
  const activeOutdatedResult = currentOutdated?.results[activeTab] ?? null
  const activeOutdatedError = currentOutdated?.errors[activeTab] ?? null
  const outdatedItemsMap = useMemo(() => {
    const items = activeOutdatedResult?.items ?? []
    return items.length ? indexGlobalOutdatedItems(items) : undefined
  }, [activeOutdatedResult])

  const checkUpdatesDisabledReason = outdatedChecking
    ? tDisabled("outdatedChecking")
    : refreshingInventory
      ? tDisabled("globalBusy")
      : !state.snapshot || !activeInventory?.available
        ? tDisabled("outdatedUnavailable")
        : null

  useEffect(() => {
    if (!previewPending) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.repeat) return
      if (stopPreview()) {
        event.preventDefault()
        restoreAfterStop.current = true
      }
    }
    // Bubble after Radix layers so an Escape they handled keeps its own behavior.
    document.addEventListener("keydown", onKeyDown)
    return () => document.removeEventListener("keydown", onKeyDown)
  }, [previewPending, stopPreview])

  useEffect(() => {
    if (blocked || !restoreAfterStop.current) return
    restoreAfterStop.current = false
    if (document.activeElement && document.activeElement !== document.body) return
    const target = returnFocusRef.current?.isConnected && !returnFocusRef.current.matches(":disabled")
      ? returnFocusRef.current : inventoryHeadingRef.current
    target?.focus({ preventScroll: true })
  }, [blocked])

  async function checkUpdates(manager: GlobalManager) {
    outdatedAbortRef.current?.abort()
    const requestAbort = new AbortController()
    outdatedAbortRef.current = requestAbort
    const revision = activeSnapshotRevision
    setOutdatedState(prev => {
      const base = prev.snapshotRevision === revision ? prev : { snapshotRevision: revision, loadingManager: null, results: {}, errors: {} }
      const nextErrors = { ...base.errors }
      delete nextErrors[manager]
      return { ...base, loadingManager: manager, errors: nextErrors }
    })
    try {
      const result = await checkBrowserGlobalOutdated({ manager }, requestAbort.signal)
      if (outdatedAbortRef.current !== requestAbort || requestAbort.signal.aborted) return
      setOutdatedState(prev => {
        if (prev.snapshotRevision !== revision) return prev
        return {
          ...prev,
          loadingManager: null,
          results: { ...prev.results, [manager]: result },
        }
      })
    } catch (cause) {
      if (outdatedAbortRef.current !== requestAbort || requestAbort.signal.aborted) return
      const code = globalError(cause).code
      setOutdatedState(prev => {
        if (prev.snapshotRevision !== revision) return prev
        return {
          ...prev,
          loadingManager: null,
          errors: { ...prev.errors, [manager]: code },
        }
      })
    } finally {
      if (outdatedAbortRef.current === requestAbort) {
        outdatedAbortRef.current = null
      }
    }
  }

  function preview(selection: GlobalSelection, trigger: HTMLButtonElement) {
    returnFocusRef.current = trigger
    void controller.preview(selection)
  }

  function closePreview(event: Event, previewId: string) {
    const current = closeStateRef.current
    const mutationStarted = current.activity?.kind === "mutation" && current.previewId === previewId
      && (current.phase === "starting" || current.phase === "tracking" || current.jobId !== null)
    if (mutationStarted || current.mutationResult?.previewId === previewId) {
      event.preventDefault()
      revealRegion(jobHeadingRef.current, { reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches })
      return
    }
    const target = returnFocusRef.current?.isConnected && !returnFocusRef.current.matches(":disabled")
      ? returnFocusRef.current : inventoryHeadingRef.current
    if (target) { event.preventDefault(); target.focus() }
  }

  return (
    <div className="min-w-0 space-y-6">
      <section aria-label={t("inventory")} className="min-w-0 space-y-4 rounded-md border border-border bg-card p-4 text-card-foreground md:p-6">
        <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
          <div className="min-w-0 space-y-1">
            <h2 ref={inventoryHeadingRef} tabIndex={-1} className="rounded-sm text-heading-lg focus-ring">{t("inventory")}</h2>
            <p className="text-caption text-muted-foreground">{t("refreshHint")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <DisabledTooltip reason={checkUpdatesDisabledReason}>
              <Button
                type="button"
                variant="secondary"
                disabled={checkUpdatesDisabledReason !== null}
                aria-busy={outdatedChecking}
                className="h-auto min-h-10 shrink-0 border-border whitespace-normal"
                onClick={() => { void checkUpdates(activeTab) }}
              >
                <GlobalActionLabel pending={outdatedChecking} icon={SearchCheckIcon}>
                  {t(outdatedChecking ? "outdated.checking" : "outdated.checkAction")}
                </GlobalActionLabel>
              </Button>
            </DisabledTooltip>
            <DisabledTooltip reason={blocked ? tDisabled("globalBusy") : null}>
              <Button
                type="button"
                variant="default"
                disabled={blocked}
                aria-busy={refreshingInventory}
                className="h-auto min-h-10 shrink-0 whitespace-normal"
                onClick={() => { void controller.inventory() }}
              >
                <GlobalActionLabel pending={refreshingInventory} icon={RefreshCwIcon}>
                  {t(refreshingInventory ? "loadingInventory" : "refresh")}
                </GlobalActionLabel>
              </Button>
            </DisabledTooltip>
          </div>
        </div>

        {state.snapshot ? (
          <div className="flex flex-wrap items-center gap-2.5 text-caption text-muted-foreground">
            <p>{t("asOf", { time: formatTimestamp(state.snapshot.asOf) })}</p>
            {state.snapshot.stale ? <Badge variant="outline">{t("stale")}</Badge> : null}
          </div>
        ) : (
          <p className="text-body-sm text-muted-foreground">{t("noInventory")}</p>
        )}

        {state.snapshotError ? (
          <p role="alert" className="text-body-sm"><GlobalCodeMessage code={state.snapshotError} /></p>
        ) : null}

        {managers.length ? (
          <Tabs
            value={activeTab}
            onValueChange={value => {
              setTab(value)
              if (value === "npm" || value === "pnpm" || value === "yarn") controller.select({ manager: value, package: "", action: "remove" })
            }}
            className="min-w-0"
          >
            <TabsList aria-label={t("manager")}>
              {managers.map(item => (
                <TabsTrigger key={item.manager} value={item.manager} disabled={blocked}>
                  {item.manager}
                </TabsTrigger>
              ))}
            </TabsList>

            {managers.map(item => (
              <GlobalManagerTabContent
                key={item.manager}
                inventory={item}
                controller={controller}
                blocked={blocked}
                outdatedResult={item.manager === activeTab ? activeOutdatedResult : currentOutdated?.results[item.manager] ?? null}
                outdatedError={item.manager === activeTab ? activeOutdatedError : currentOutdated?.errors[item.manager] ?? null}
                outdatedItems={item.manager === activeTab ? outdatedItemsMap : undefined}
                onPreview={preview}
              />
            ))}
          </Tabs>
        ) : state.snapshot ? (
          <p className="text-body-sm">{t("noManagers")}</p>
        ) : null}
      </section>

      {availableManagers.length > 0 ? (
        <GlobalPackageInstallCard
          managers={availableManagers}
          activeManager={activeInventory?.available ? activeInventory.manager : availableManagers[0].manager}
          controller={controller}
          blocked={blocked}
          onPreview={preview}
        />
      ) : null}

      <GlobalPackageJob controller={controller} headingRef={jobHeadingRef} />

      {state.form.preview ? (
        <GlobalPackagePreview
          key={state.form.preview.previewId}
          controller={controller}
          blocked={blocked}
          onCloseAutoFocus={closePreview}
          onCancel={() => {
            // Persist dismissal so returning before the server preview TTL expires will not reopen it.
            controller.dismissPreview()
          }}
        />
      ) : null}
    </div>
  )
}
