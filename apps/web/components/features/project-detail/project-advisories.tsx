"use client"

import { AlertTriangleIcon, ShieldAlertIcon } from "lucide-react"
import { useMemo, useRef, useState } from "react"
import { useFormatter, useLocale, useTranslations } from "next-intl"
import { DiscoveryControls, DiscoveryFilter, DiscoverySort, DiscoveryEmpty } from "@/components/shared/list-discovery"
import { DisabledTooltip } from "@/components/shared/disabled-tooltip"
import { ListPagination, useListPagination } from "@/components/shared/list-pagination"
import { useViewState } from "@/hooks/use-navigation-continuity"
import { makeViewStateKey } from "@/lib/ui/navigation-targets"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import type { ProjectAdvisory, ProjectDependency, RunnerContext } from "@/lib/api/types"
import type { RunnerSelection } from "@/lib/npm-runner/runner-policy"
import { selectAdvisories, ADVISORY_SEVERITY_FILTERS, ADVISORY_EXPOSURE_FILTERS } from "@/lib/projects/detail-filters"
import { ADVISORY_DISCOVERY, advisoryDiscoveryCodec } from "@/lib/projects/detail-discovery-state"
import {
  advisorySeverityBadgeVariant,
  canUpgradeDependency,
  resolveProjectPackageMutationBlock,
} from "@/lib/projects/project-runner-handoff"
import type messages from "@/messages/vi.json"

export function ProjectAdvisories({
  items,
  resourceKey,
  declaredDependencies = [],
  runnerContext = null,
  contextError = null,
  runnerBusy = false,
  onSelectRunnerAction,
  onFocusDependency,
}: {
  items: readonly ProjectAdvisory[]
  resourceKey?: string
  declaredDependencies?: readonly ProjectDependency[]
  runnerContext?: RunnerContext | null
  contextError?: string | null
  runnerBusy?: boolean
  onSelectRunnerAction?: (selection: Omit<RunnerSelection, "consoleShell">, focusTarget?: "run" | "package") => void
  onFocusDependency?: (name: string) => void
}) {
  const t = useTranslations("projectDetail")
  const tRunner = useTranslations("npmRunner")
  const tDisabled = useTranslations("disabledReasons")
  const format = useFormatter()
  const d = useTranslations("listDiscovery")
  const locale = useLocale()
  const persisted = useViewState(makeViewStateKey("project-advisories", resourceKey), advisoryDiscoveryCodec, ADVISORY_DISCOVERY)
  const [local, setLocal] = useState(ADVISORY_DISCOVERY)
  const [view, setView, reset] = resourceKey ? persisted : [local, setLocal, () => setLocal(ADVISORY_DISCOVERY)] as const
  const sorted = useMemo(() => selectAdvisories(items, view.query, view.sort, locale, view), [items, view, locale])
  const listAnchorRef = useRef<HTMLDivElement | null>(null)
  const advisoriesResetKey = useMemo(() => JSON.stringify([resourceKey ?? "", view]), [resourceKey, view])
  const advisoriesPagination = useListPagination(sorted, {
    resetKey: advisoriesResetKey,
    scrollTargetRef: listAnchorRef,
  })
  const declaredByName = useMemo(
    () => new Map(declaredDependencies.map(dep => [dep.name, dep])),
    [declaredDependencies],
  )
  const mutationBlockCode = resolveProjectPackageMutationBlock(runnerContext, contextError, runnerBusy)
  const mutationReason = mutationBlockCode
    ? (() => {
        const key = `errors.${mutationBlockCode}` as `errors.${keyof typeof messages.npmRunner.errors}`
        return tRunner.has(key) ? tRunner(key) : tRunner("errors.UNKNOWN")
      })()
    : null
  const canMutate = Boolean(onSelectRunnerAction) && mutationBlockCode === null

  return (
    <section id="project-advisories" className="min-w-0 space-y-4" aria-label={t("audit.title")}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-heading-md">{t("audit.title")}</h2>
        {onSelectRunnerAction && items.length > 0 ? (
          <DisabledTooltip reason={mutationReason}>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={!canMutate}
              onClick={() => onSelectRunnerAction({ action: "audit_fix" })}
            >
              <ShieldAlertIcon data-icon="inline-start" aria-hidden="true" />
              {t("audit.auditFixCta")}
            </Button>
          </DisabledTooltip>
        ) : null}
      </div>
      <p className="text-body-sm text-muted-foreground">{t("audit.lockfileCoverage")}</p>
      <p className="text-body-sm">{t("audit.notInstalledState")}</p>
      <p className="text-body-sm">{t("audit.count", { count: items.length, formattedCount: format.number(items.length) })}</p>
      <DiscoveryControls query={view.query} onQueryChange={query => setView({ ...view, query })} count={sorted.length} total={items.length} onReset={reset}>
        <DiscoveryFilter label={d("severities")} value={view.severities} options={ADVISORY_SEVERITY_FILTERS.map(value => ({ value, label: d(`values.${value}`), count: items.filter(item => item.severity === value).length }))} onValueChange={severities => setView({ ...view, severities })} />
        <DiscoveryFilter label={d("exposures")} value={view.exposures} options={ADVISORY_EXPOSURE_FILTERS.map(value => ({ value, label: d(`values.${value}`), count: items.filter(item => item.direct === (value === "direct")).length }))} onValueChange={exposures => setView({ ...view, exposures })} />
        <DiscoverySort value={view.sort} options={[{ value: "severity", label: d("severity") }, { value: "name", label: d("name") }]} onValueChange={sort => setView({ ...view, sort })} />
      </DiscoveryControls>
      {sorted.length === 0 ? <DiscoveryEmpty total={items.length} /> : (
        <div ref={listAnchorRef} className="min-w-0 scroll-mt-20 space-y-4">
          <ul className="min-w-0 space-y-4">{advisoriesPagination.items.map(item => {
            const severityKey = `audit.severities.${item.severity}` as `audit.severities.${keyof typeof messages.projectDetail.audit.severities}`
            const declared = item.direct ? declaredByName.get(item.name) : undefined
            const upgradable = declared ? canUpgradeDependency(declared) : false
            const upgradeDisabledReason = mutationReason ?? (upgradable ? null : tDisabled("upgradePeerOnly"))
            return (
              <li key={JSON.stringify([item.name, item.id, item.range])} className="min-w-0 space-y-3 rounded-md border border-border bg-card p-4 text-body-sm text-card-foreground [overflow-wrap:anywhere]">
                <Badge variant={advisorySeverityBadgeVariant(item.severity)} className="h-auto min-h-6 max-w-full py-1 leading-tight whitespace-normal">
                  <AlertTriangleIcon aria-hidden="true" />
                  {t("audit.severity")}: {t.has(severityKey) ? t(severityKey) : item.severity}
                </Badge>
                <h3 className="text-heading-md">{item.url !== null ? (
                  <a href={item.url} rel="noreferrer" target="_blank" className="rounded-sm text-ink-soft underline focus-ring">{item.title}</a>
                ) : item.title}</h3>
                <p className="font-mono">{item.name}</p>
                <p>{t(item.direct ? "audit.direct" : "audit.transitive")}</p>
                <dl className="space-y-2">
                  <div><dt className="text-muted-foreground">{t("audit.affectedVersions")}</dt><dd className="font-mono">{item.affectedVersions.length ? item.affectedVersions.join(", ") : t("dependencies.unknown")}</dd></div>
                  <div><dt className="text-muted-foreground">{t("audit.range")}</dt><dd className="font-mono">{item.range}</dd></div>
                </dl>
                {onSelectRunnerAction || (declared && onFocusDependency) ? (
                  <div className="flex flex-wrap gap-2 border-t border-border/60 pt-3">
                    {declared && onSelectRunnerAction ? (
                      <>
                        <DisabledTooltip reason={mutationReason}>
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={!canMutate}
                            onClick={() => onSelectRunnerAction({ action: "update_one", package: declared.name })}
                          >
                            {t("audit.fixUpdate")}
                          </Button>
                        </DisabledTooltip>
                        <DisabledTooltip reason={upgradeDisabledReason}>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={!canMutate || !upgradable}
                            onClick={() => onSelectRunnerAction({ action: "upgrade_one", package: declared.name })}
                          >
                            {t("audit.fixLatest")}
                          </Button>
                        </DisabledTooltip>
                      </>
                    ) : onSelectRunnerAction ? (
                      <DisabledTooltip reason={mutationReason}>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={!canMutate}
                          onClick={() => onSelectRunnerAction({ action: "audit_fix" })}
                        >
                          {t("audit.prepareAuditFix")}
                        </Button>
                      </DisabledTooltip>
                    ) : null}
                    {declared && onFocusDependency ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => onFocusDependency(declared.name)}
                      >
                        {t("audit.viewDependency")}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </li>
            )
          })}</ul>
          <ListPagination
            meta={advisoriesPagination.meta}
            pageSize={advisoriesPagination.pageSize}
            showPageSizeSelector={advisoriesPagination.showPageSizeSelector}
            onPageChange={advisoriesPagination.setPage}
            onPageSizeChange={advisoriesPagination.setPageSize}
          />
        </div>
      )}
    </section>
  )
}
