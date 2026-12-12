"use client"

import { AlertTriangleIcon, ArrowUpIcon, PlusIcon } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { useFormatter, useLocale, useTranslations } from "next-intl"
import { DiscoveryControls, DiscoveryFilter, DiscoverySort, DiscoveryEmpty } from "@/components/shared/list-discovery"
import { DisabledTooltip } from "@/components/shared/disabled-tooltip"
import { ListPagination, useListPagination } from "@/components/shared/list-pagination"
import { useViewState } from "@/hooks/use-navigation-continuity"
import { makeViewStateKey } from "@/lib/ui/navigation-targets"
import {
  DEPENDENCY_GROUP_FILTERS,
  DEPENDENCY_STATUS_FILTERS,
  selectDependencies,
  createDependencyStatusReader,
} from "@/lib/projects/detail-filters"

type DependencyStatusFilter = (typeof DEPENDENCY_STATUS_FILTERS)[number]
import { DEPENDENCY_DISCOVERY, dependencyDiscoveryCodec } from "@/lib/projects/detail-discovery-state"
import type { RunnerSelection } from "@/lib/npm-runner/runner-policy"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import type { ProjectAnalysisCode, ProjectAnalysisJob, ProjectDependency, ProjectOutdated, RunnerContext } from "@/lib/api/types"
import { createProjectDependencyBadgeReader, createProjectDependencyRowsReader } from "@/lib/projects/project-detail-list"
import {
  canUpgradeDependency,
  resolveProjectPackageMutationBlock,
  summarizeOutdatedBatch,
} from "@/lib/projects/project-runner-handoff"
import type messages from "@/messages/vi.json"

function DependencyName({ dependency, badges }: {
  dependency: ProjectDependency
  badges: { outdated: boolean; vulnerable: boolean }
}) {
  const t = useTranslations("projectDetail")
  return (
    <div className="min-w-0 space-y-2 [overflow-wrap:anywhere]">
      <p className="font-mono font-semibold">{dependency.name}</p>
      {badges.outdated || badges.vulnerable ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {badges.outdated ? (
            <Badge variant="secondary" className="h-auto min-h-6 max-w-full py-1 leading-tight whitespace-normal">
              <ArrowUpIcon aria-hidden="true" />
              {t("dependencies.outdated")}
            </Badge>
          ) : null}
          {badges.vulnerable ? (
            <Badge variant="warning" className="h-auto min-h-6 max-w-full py-1 leading-tight whitespace-normal">
              <AlertTriangleIcon aria-hidden="true" />
              {t("dependencies.vulnerable")}
            </Badge>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function DependencyWarning({ warning }: { warning: ProjectAnalysisCode | null | undefined }) {
  const t = useTranslations("projectDetail")
  if (!warning) return null
  const key = `errors.${warning}` as `errors.${keyof typeof messages.projectDetail.errors}`
  return <p className="mt-2 text-body-sm font-medium text-warning"><AlertTriangleIcon aria-hidden="true" className="mr-1.5 inline size-4" />{t.has(key) ? t(key) : t("errors.UNKNOWN")}</p>
}

function DependencyVersions({ lockedVersions, result }: { lockedVersions: readonly string[]; result?: ProjectOutdated }) {
  const t = useTranslations("projectDetail")
  return (
    <div className="min-w-0 space-y-2 [overflow-wrap:anywhere]">
      <dl className="space-y-2">
        <div><dt className="text-muted-foreground">{t("dependencies.locked")}</dt><dd className="font-mono">{lockedVersions.length ? lockedVersions.join(", ") : t("dependencies.unknown")}</dd></div>
        <div><dt className="text-muted-foreground">{t("dependencies.wanted")}</dt><dd className="font-mono">{result?.wanted ?? t("dependencies.unknown")}</dd></div>
        <div><dt className="text-muted-foreground">{t("dependencies.latest")}</dt><dd className="font-mono">{result?.latest ?? t("dependencies.unknown")}</dd></div>
      </dl>
      <DependencyWarning warning={result?.warning} />
    </div>
  )
}

function DependencyActionsCell({
  dependency,
  mutationReason,
  canMutate,
  onSelectRunnerAction,
}: {
  dependency: ProjectDependency
  mutationReason: string | null
  canMutate: boolean
  onSelectRunnerAction?: (selection: Omit<RunnerSelection, "consoleShell">, focusTarget?: "run" | "package") => void
}) {
  const t = useTranslations("projectDetail")
  const tDisabled = useTranslations("disabledReasons")
  const upgradable = canUpgradeDependency(dependency)
  const upgradeDisabledReason = mutationReason ?? (upgradable ? null : tDisabled("upgradePeerOnly"))

  return (
    <div className="flex flex-wrap gap-1.5">
      <DisabledTooltip reason={mutationReason}>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={!canMutate}
          onClick={() => onSelectRunnerAction?.({ action: "update_one", package: dependency.name })}
        >
          {t("dependencies.actionUpdate")}
        </Button>
      </DisabledTooltip>
      <DisabledTooltip reason={upgradeDisabledReason}>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!canMutate || !upgradable}
          onClick={() => onSelectRunnerAction?.({ action: "upgrade_one", package: dependency.name })}
        >
          {t("dependencies.actionLatest")}
        </Button>
      </DisabledTooltip>
      <DisabledTooltip reason={mutationReason}>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!canMutate}
          onClick={() => onSelectRunnerAction?.({ action: "uninstall_one", package: dependency.name })}
        >
          {t("dependencies.actionRemove")}
        </Button>
      </DisabledTooltip>
    </div>
  )
}

export function ProjectDependencies({
  dependencies,
  job,
  resourceKey,
  inputHash,
  scanId,
  mutationGeneration = 0,
  analysisStale = false,
  runnerContext = null,
  contextError = null,
  runnerBusy = false,
  focusRequest = null,
  onSelectRunnerAction,
}: {
  dependencies: readonly ProjectDependency[]
  job: ProjectAnalysisJob | null
  resourceKey?: string
  inputHash?: string
  scanId?: string
  mutationGeneration?: number
  analysisStale?: boolean
  runnerContext?: RunnerContext | null
  contextError?: string | null
  runnerBusy?: boolean
  focusRequest?: { id: number; statuses?: DependencyStatusFilter[]; query?: string } | null
  onSelectRunnerAction?: (selection: Omit<RunnerSelection, "consoleShell">, focusTarget?: "run" | "package") => void
}) {
  const t = useTranslations("projectDetail")
  const tRunner = useTranslations("npmRunner")
  const tDisabled = useTranslations("disabledReasons")
  const format = useFormatter()
  const d = useTranslations("listDiscovery")
  const locale = useLocale()
  const persisted = useViewState(makeViewStateKey("project-dependencies", resourceKey), dependencyDiscoveryCodec, DEPENDENCY_DISCOVERY)
  const [local, setLocal] = useState(DEPENDENCY_DISCOVERY)
  const [view, setView, reset] = resourceKey ? persisted : [local, setLocal, () => setLocal(DEPENDENCY_DISCOVERY)] as const
  const selectionScope = [
    resourceKey ?? "",
    inputHash ?? "",
    scanId ?? "",
    String(mutationGeneration),
    job?.jobId ?? "",
    job?.finishedAt ?? "",
    analysisStale ? "stale" : "fresh",
  ].join("::")
  const [selectionState, setSelectionState] = useState<{ scope: string; names: string[] }>(() => ({
    scope: selectionScope,
    names: [],
  }))
  const selectedNames = useMemo(
    () => (selectionState.scope === selectionScope ? selectionState.names : []),
    [selectionScope, selectionState],
  )
  function setSelectedNames(updater: string[] | ((prev: string[]) => string[])) {
    setSelectionState(prev => {
      const current = prev.scope === selectionScope ? prev.names : []
      const next = typeof updater === "function" ? updater(current) : updater
      return { scope: selectionScope, names: next }
    })
  }

  const viewRef = useRef(view)
  const setViewRef = useRef(setView)
  useEffect(() => {
    viewRef.current = view
    setViewRef.current = setView
  }, [view, setView])

  useEffect(() => {
    if (!focusRequest) return
    const next = { ...viewRef.current }
    if (focusRequest.statuses !== undefined) next.statuses = focusRequest.statuses
    if (focusRequest.query !== undefined) next.query = focusRequest.query
    setViewRef.current(next)
  }, [focusRequest])

  const validSelected = useMemo(() => {
    const known = new Set(dependencies.map(item => item.name))
    return selectedNames.filter(name => known.has(name))
  }, [dependencies, selectedNames])
  const selectedSet = useMemo(() => new Set(validSelected), [validSelected])

  const batchSummary = useMemo(
    () => summarizeOutdatedBatch(
      dependencies,
      job,
      50,
      inputHash || scanId ? { inputHash, scanId } : null,
    ),
    [dependencies, inputHash, job, scanId],
  )
  const batchStale = analysisStale || batchSummary.stale
  const outdatedBatchNames = batchStale ? [] : batchSummary.updatableNames
  const latestOnlyOutdatedCount = batchStale ? 0 : batchSummary.latestOnlyCount
  const hasStaleOutdated = batchStale && job !== null && job.outdated.items.some(
    row => row.behindWanted === true || row.behindLatest === true,
  )
  const showSelectOutdated = outdatedBatchNames.length > 0 || latestOnlyOutdatedCount > 0 || hasStaleOutdated

  const mutationBlockCode = resolveProjectPackageMutationBlock(runnerContext, contextError, runnerBusy)
  const mutationReason = mutationBlockCode
    ? (() => {
        const key = `errors.${mutationBlockCode}` as `errors.${keyof typeof messages.npmRunner.errors}`
        return tRunner.has(key) ? tRunner(key) : tRunner("errors.UNKNOWN")
      })()
    : null
  const canMutate = Boolean(onSelectRunnerAction) && mutationBlockCode === null
  const selectOutdatedDisabledReason = mutationReason ?? (
    batchStale
      ? tDisabled("selectOutdatedStale")
      : outdatedBatchNames.length === 0 && latestOnlyOutdatedCount > 0
        ? tDisabled("selectOutdatedLatestOnly")
        : null
  )

  function togglePackageSelection(name: string, checked: boolean) {
    setSelectedNames(prev => {
      if (checked) {
        if (prev.includes(name) || prev.length >= 50) return prev
        return [...prev, name]
      }
      return prev.filter(item => item !== name)
    })
  }

  const visible = useMemo(() => selectDependencies(dependencies, job, view.query, view.sort, locale, view), [dependencies, job, view, locale])
  const readStatus = createDependencyStatusReader(job)
  const listAnchorRef = useRef<HTMLDivElement | null>(null)
  const depsResetKey = useMemo(() => JSON.stringify([resourceKey ?? "", view]), [resourceKey, view])
  const depsPagination = useListPagination(visible, {
    resetKey: depsResetKey,
    scrollTargetRef: listAnchorRef,
  })
  const items = useMemo(() => {
    const readBadges = createProjectDependencyBadgeReader(job)
    const readRows = createProjectDependencyRowsReader(job?.outdated.items ?? [], batchStale)
    return depsPagination.items.map(dependency => ({ dependency, badges: readBadges(dependency.name), rows: readRows(dependency) }))
  }, [depsPagination.items, job, batchStale])

  return (
    <section id="project-dependencies" className="min-w-0 space-y-4" aria-label={t("dependencies.title")}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-heading-md">{t("dependencies.title")}</h2>
        {onSelectRunnerAction ? (
          <div className="flex flex-wrap items-center gap-2">
            {showSelectOutdated ? (
              <DisabledTooltip reason={selectOutdatedDisabledReason}>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!canMutate || outdatedBatchNames.length === 0}
                  onClick={() => setSelectedNames(outdatedBatchNames)}
                >
                  {t("dependencies.selectOutdated")}
                </Button>
              </DisabledTooltip>
            ) : null}
            <DisabledTooltip reason={mutationReason}>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={!canMutate}
                onClick={() => onSelectRunnerAction({
                  action: "install_one",
                  package: "",
                  dependencyGroup: "dependencies",
                }, "package")}
              >
                <PlusIcon data-icon="inline-start" aria-hidden="true" />
                {t("dependencies.installPackage")}
              </Button>
            </DisabledTooltip>
          </div>
        ) : null}
      </div>
      {onSelectRunnerAction && !batchStale && latestOnlyOutdatedCount > 0 ? (
        <p className="text-caption text-muted-foreground">
          {t("dependencies.latestOnlyBatchHint", {
            count: latestOnlyOutdatedCount,
            formattedCount: format.number(latestOnlyOutdatedCount),
          })}
        </p>
      ) : null}

      <DiscoveryControls query={view.query} onQueryChange={query => setView({ ...view, query })} count={visible.length} total={dependencies.length} onReset={reset}>
        <DiscoveryFilter label={d("groups")} value={view.groups} options={DEPENDENCY_GROUP_FILTERS.map(value => ({ value, label: d(`values.${value}`), count: dependencies.filter(item => item.declarations.some(row => row.group === value)).length }))} onValueChange={groups => setView({ ...view, groups })} />
        <DiscoveryFilter label={d("statuses")} value={view.statuses} options={DEPENDENCY_STATUS_FILTERS.map(value => ({ value, label: d(`values.${value}`), count: dependencies.filter(item => readStatus(item)[value]).length }))} onValueChange={statuses => setView({ ...view, statuses })} />
        <DiscoverySort value={view.sort} options={[{ value: "name", label: d("name") }, { value: "status", label: d("status") }]} onValueChange={sort => setView({ ...view, sort })} />
      </DiscoveryControls>

      {validSelected.length > 0 && onSelectRunnerAction ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-card p-3 text-body-sm">
          <p className="font-medium text-foreground">
            {t("dependencies.selectedCount", { count: format.number(validSelected.length) })}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <DisabledTooltip reason={mutationReason}>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={!canMutate}
                onClick={() => onSelectRunnerAction({ action: "update_many", packages: validSelected })}
              >
                {t("dependencies.updateSelected", { count: format.number(validSelected.length) })}
              </Button>
            </DisabledTooltip>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setSelectedNames([])}
            >
              {t("dependencies.clearSelection")}
            </Button>
          </div>
        </div>
      ) : null}

      <p className="text-body-sm text-muted-foreground">{t("dependencies.count", { count: dependencies.length, formattedCount: format.number(dependencies.length) })}</p>
      {visible.length === 0 ? <DiscoveryEmpty total={dependencies.length} /> : (
        <div ref={listAnchorRef} className="min-w-0 scroll-mt-20 space-y-4">
          <div className="hidden min-w-0 overflow-x-auto rounded-md bg-card text-card-foreground lg:block">
            <Table>
              <TableCaption className="sr-only">{t("dependencies.title")}</TableCaption>
              <TableHeader><TableRow>
                {onSelectRunnerAction ? <TableHead scope="col" className="w-10"><span className="sr-only">{t("dependencies.actionsColumn")}</span></TableHead> : null}
                <TableHead scope="col" className="whitespace-normal">{t("dependencies.name")}</TableHead>
                <TableHead scope="col" className="whitespace-normal">{t("dependencies.groups")}</TableHead>
                <TableHead scope="col" className="whitespace-normal">{t("dependencies.spec")}</TableHead>
                <TableHead scope="col" className="whitespace-normal">{t("dependencies.locked")}</TableHead>
                <TableHead scope="col" className="whitespace-normal">{t("dependencies.wanted")}</TableHead>
                <TableHead scope="col" className="whitespace-normal">{t("dependencies.latest")}</TableHead>
                {onSelectRunnerAction ? <TableHead scope="col" className="whitespace-normal">{t("dependencies.actionsColumn")}</TableHead> : null}
              </TableRow></TableHeader>
              <TableBody>{items.flatMap(({ dependency, badges, rows }) => {
                const isSelected = selectedSet.has(dependency.name)
                const atLimit = !isSelected && validSelected.length >= 50
                const checkboxDisabledReason = mutationReason ?? (atLimit ? tDisabled("maxBatchPackages") : null)
                return rows.map((row, index) => (
                  <TableRow key={JSON.stringify([dependency.name, row.spec])}>
                    {index === 0 && onSelectRunnerAction ? (
                      <TableCell rowSpan={rows.length} className="align-top">
                        <DisabledTooltip reason={checkboxDisabledReason}>
                          <Checkbox
                            checked={isSelected}
                            disabled={!canMutate || atLimit}
                            aria-label={t("dependencies.selectRow", { name: dependency.name })}
                            onCheckedChange={(checked) => togglePackageSelection(dependency.name, checked === true)}
                          />
                        </DisabledTooltip>
                      </TableCell>
                    ) : null}
                    {index === 0 ? (
                      <TableCell rowSpan={rows.length} className="align-top whitespace-normal">
                        <DependencyName dependency={dependency} badges={badges} />
                      </TableCell>
                    ) : null}
                    <TableCell className="align-top font-mono whitespace-normal [overflow-wrap:anywhere]">{row.groups.map(group => <p key={group}>{group}</p>)}</TableCell>
                    <TableCell className="align-top font-mono whitespace-normal [overflow-wrap:anywhere]">{row.spec}</TableCell>
                    <TableCell className="align-top font-mono whitespace-normal [overflow-wrap:anywhere]">{row.lockedVersions.join(", ") || t("dependencies.unknown")}</TableCell>
                    <TableCell className="align-top font-mono whitespace-normal [overflow-wrap:anywhere]">{row.result?.wanted ?? t("dependencies.unknown")}</TableCell>
                    <TableCell className="align-top whitespace-normal [overflow-wrap:anywhere]">
                      <p className="font-mono">{row.result?.latest ?? t("dependencies.unknown")}</p>
                      <DependencyWarning warning={row.result?.warning} />
                    </TableCell>
                    {index === 0 && onSelectRunnerAction ? (
                      <TableCell rowSpan={rows.length} className="align-top">
                        <DependencyActionsCell
                          dependency={dependency}
                          mutationReason={mutationReason}
                          canMutate={canMutate}
                          onSelectRunnerAction={onSelectRunnerAction}
                        />
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))
              })}</TableBody>
            </Table>
          </div>
          <ul className="grid min-w-0 gap-4 lg:hidden" aria-label={t("dependencies.title")}>{items.map(({ dependency, badges, rows }) => {
            const isSelected = selectedSet.has(dependency.name)
            const atLimit = !isSelected && validSelected.length >= 50
            const checkboxDisabledReason = mutationReason ?? (atLimit ? tDisabled("maxBatchPackages") : null)
            return (
              <li key={dependency.name} className="min-w-0"><Card className="min-w-0">
                <CardHeader className="flex flex-row items-start justify-between gap-3 min-w-0">
                  <CardTitle className="min-w-0"><DependencyName dependency={dependency} badges={badges} /></CardTitle>
                  {onSelectRunnerAction ? (
                    <DisabledTooltip reason={checkboxDisabledReason}>
                      <Checkbox
                        checked={isSelected}
                        disabled={!canMutate || atLimit}
                        aria-label={t("dependencies.selectRow", { name: dependency.name })}
                        onCheckedChange={(checked) => togglePackageSelection(dependency.name, checked === true)}
                      />
                    </DisabledTooltip>
                  ) : null}
                </CardHeader>
                <CardContent className="min-w-0 space-y-4 text-body-sm">
                  <div className="divide-y divide-border">
                    {rows.map(row => (
                      <div key={row.spec} className="min-w-0 space-y-4 py-4 first:pt-0 last:pb-0">
                        <dl className="min-w-0 [overflow-wrap:anywhere]">
                          <dt className="font-mono text-muted-foreground">{row.groups.join(", ")}</dt>
                          <dd className="font-mono">{row.spec}</dd>
                        </dl>
                        <DependencyVersions lockedVersions={row.lockedVersions} result={row.result} />
                      </div>
                    ))}
                  </div>
                  {onSelectRunnerAction ? (
                    <div className="border-t border-border pt-3">
                      <DependencyActionsCell
                        dependency={dependency}
                        mutationReason={mutationReason}
                        canMutate={canMutate}
                        onSelectRunnerAction={onSelectRunnerAction}
                      />
                    </div>
                  ) : null}
                </CardContent>
              </Card></li>
            )
          })}</ul>
          <ListPagination
            meta={depsPagination.meta}
            pageSize={depsPagination.pageSize}
            showPageSizeSelector={depsPagination.showPageSizeSelector}
            onPageChange={depsPagination.setPage}
            onPageSizeChange={depsPagination.setPageSize}
          />
        </div>
      )}
    </section>
  )
}
