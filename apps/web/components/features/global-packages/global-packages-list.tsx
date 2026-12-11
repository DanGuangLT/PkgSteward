"use client"

import { useMemo, useRef } from "react"
import { useLocale, useTranslations } from "next-intl"
import { DiscoveryControls, DiscoveryFilter, DiscoverySort, DiscoveryEmpty } from "@/components/shared/list-discovery"
import { ListPagination, useListPagination } from "@/components/shared/list-pagination"
import { GLOBAL_STATUSES, selectGlobalPackages, type GlobalDiscovery } from "@/lib/global-packages/discovery"
import { globalOutdatedItemKey } from "@/lib/global-packages/global-outdated"
import { Badge } from "@/components/ui/badge"
import { GlobalPackageActions } from "@/components/features/global-packages/global-package-actions"
import { GlobalCodeMessage } from "@/components/features/global-packages/global-package-job"
import type { GlobalController } from "@/components/features/global-packages/global-packages-panel"
import type { GlobalSelection } from "@/lib/global-packages/global-preview-form"
import type { GlobalManagerInventory, GlobalOutdatedItem } from "@/lib/global-packages/global-types"

export function GlobalPackagesList({
  inventory,
  controller,
  blocked,
  view,
  onViewChange,
  onReset,
  outdatedItems,
  onPreview,
}: {
  inventory: GlobalManagerInventory
  controller: GlobalController
  blocked: boolean
  view: GlobalDiscovery
  onViewChange(next: GlobalDiscovery): void
  onReset(): void
  outdatedItems?: ReadonlyMap<string, GlobalOutdatedItem>
  onPreview(selection: GlobalSelection, trigger: HTMLButtonElement): void
}) {
  const t = useTranslations("globalPackages")
  const d = useTranslations("listDiscovery")
  const locale = useLocale()
  const rows = selectGlobalPackages(inventory.packages, view, locale)
  const listAnchorRef = useRef<HTMLDivElement | null>(null)
  const globalResetKey = useMemo(
    () => JSON.stringify([inventory.manager, inventory.globalRoot, view]),
    [inventory.manager, inventory.globalRoot, view],
  )
  const globalPagination = useListPagination(rows, {
    resetKey: globalResetKey,
    scrollTargetRef: listAnchorRef,
  })

  return (
    <div className="min-w-0 space-y-4">
      <DiscoveryControls query={view.query} onQueryChange={query => onViewChange({ ...view, query })} count={rows.length} total={inventory.packages.length} onReset={onReset}>
        <DiscoveryFilter label={d("statuses")} value={view.statuses} options={GLOBAL_STATUSES.map(value => ({ value, label: d(`values.${value}`), count: inventory.packages.filter(row => row.status === value).length }))} onValueChange={statuses => onViewChange({ ...view, statuses })} />
        <DiscoverySort value={view.sort} options={[{ value: "name", label: d("name") }, { value: "version", label: d("version") }]} onValueChange={sort => onViewChange({ ...view, sort })} />
      </DiscoveryControls>
      <div ref={listAnchorRef} className="min-w-0 scroll-mt-20 overflow-hidden rounded-md border border-border bg-card text-card-foreground">
        <div aria-hidden="true" className="hidden min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,0.75fr)_minmax(0,1fr)_minmax(0,1.5fr)] gap-4 border-b border-border bg-muted px-4 py-3 text-caption font-semibold lg:grid">
          <span>{t("package")}</span><span>{t("version")}</span><span>{t("statusLabel")}</span><span>{t("actions")}</span>
        </div>
        {rows.length ? (
          <ul role="list" className="min-w-0 divide-y divide-border" aria-label={t("inventory")}>
            {globalPagination.items.map(pkg => {
              const manageable = pkg.status === "manageable" && pkg.reason === null
              // npm itself is managed by the npm version card above the list (M9G).
              const npmSelf = inventory.manager === "npm" && pkg.name === "npm"
              const outdated = outdatedItems?.get(globalOutdatedItemKey(inventory.manager, pkg.name)) ?? null
              const quickLatestVersion = manageable && outdated?.behindLatest && outdated.latestVersion ? outdated.latestVersion : null
              return (
                <li key={pkg.name} className="grid min-w-0 gap-4 p-4 text-body-sm transition-colors hover:bg-muted/30 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.75fr)_minmax(0,1fr)_minmax(0,1.5fr)]">
                  <div className="min-w-0 space-y-1.5">
                    <h3 className="font-semibold text-foreground [overflow-wrap:anywhere]">{pkg.name}</h3>
                    <dl className="min-w-0 text-caption">
                      <dt className="text-muted-foreground">{t("bins")}</dt>
                      <dd className="font-mono text-foreground [overflow-wrap:anywhere]">{pkg.bins.length ? pkg.bins.map(bin => bin.name).join(", ") : t("none")}</dd>
                    </dl>
                  </div>
                  <dl className="min-w-0">
                    <dt className="text-caption text-muted-foreground lg:sr-only">{t("version")}</dt>
                    <dd className="min-w-0 space-y-1.5">
                      <p className="font-mono tabular-nums [overflow-wrap:anywhere]">{pkg.version}</p>
                      {outdated ? (
                        <div className="flex flex-wrap gap-1.5">
                          {outdated.behindLatest && outdated.latestVersion ? (
                            <Badge variant="warning" className="h-auto min-h-6 max-w-full py-0.5 leading-tight whitespace-normal">
                              {t("outdated.behindBadge", { latest: outdated.latestVersion })}
                            </Badge>
                          ) : !outdated.warning && outdated.latestVersion ? (
                            <Badge variant="success" className="h-auto min-h-6 max-w-full py-0.5 leading-tight whitespace-normal">
                              {t("outdated.upToDateBadge")}
                            </Badge>
                          ) : null}
                          {outdated.deprecated ? (
                            <Badge variant="destructive" className="h-auto min-h-6 max-w-full py-0.5 leading-tight whitespace-normal">
                              {t("outdated.deprecatedBadge")}
                            </Badge>
                          ) : null}
                          {outdated.warning ? (
                            <div className="w-full space-y-1">
                              <Badge variant="outline" className="h-auto min-h-6 max-w-full py-0.5 leading-tight whitespace-normal">
                                {t("outdated.warningBadge")}
                              </Badge>
                              <p className="text-caption text-muted-foreground [overflow-wrap:anywhere]">
                                <GlobalCodeMessage code={outdated.warning} />
                              </p>
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </dd>
                  </dl>
                  <dl className="min-w-0">
                    <dt className="text-caption text-muted-foreground lg:sr-only">{t("statusLabel")}</dt>
                    <dd className="space-y-1.5 [overflow-wrap:anywhere]">
                      <Badge variant={manageable ? "success" : "outline"} className="h-auto min-h-6 max-w-full py-1 leading-tight whitespace-normal">
                        {t(manageable ? "ready" : pkg.status === "manageable" ? "packageStatus.actionsUnavailable" : `packageStatus.${pkg.status}`)}
                      </Badge>
                      {npmSelf ? <p className="text-caption text-muted-foreground">{t("npmVersion.listHint")}</p>
                        : !manageable ? <p className="text-caption text-muted-foreground"><GlobalCodeMessage code={pkg.reason ?? (pkg.status === "linked" ? "LINKED_PACKAGE" : pkg.status === "protected" ? "PROTECTED_PACKAGE" : "UNKNOWN")} /></p> : null}
                    </dd>
                  </dl>
                  <div className="min-w-0 space-y-2">
                    <p className="text-caption text-muted-foreground lg:sr-only">{t("actions")}</p>
                    {manageable ? (
                      <GlobalPackageActions
                        manager={inventory.manager}
                        pkg={pkg}
                        latestVersion={quickLatestVersion}
                        controller={controller}
                        blocked={blocked}
                        onPreview={onPreview}
                      />
                    ) : (
                      <p className="text-caption text-muted-foreground">{t("packageStatus.actionsUnavailable")}</p>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        ) : (
          <div className="p-4"><DiscoveryEmpty total={inventory.packages.length} /></div>
        )}
      </div>
      <ListPagination
        meta={globalPagination.meta}
        pageSize={globalPagination.pageSize}
        showPageSizeSelector={globalPagination.showPageSizeSelector}
        onPageChange={globalPagination.setPage}
        onPageSizeChange={globalPagination.setPageSize}
      />
    </div>
  )
}
