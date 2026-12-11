"use client"

import { CheckCircle2Icon, CpuIcon, PackageIcon, ShieldIcon } from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"

import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import { isGlobalKpiFilterActive, type GlobalKpiFilterTarget } from "@/lib/global-packages/global-outdated"
import type { GlobalManagerMetrics } from "@/lib/global-packages/global-metrics"
import type { GlobalPackage } from "@/lib/global-packages/global-types"

export function GlobalManagerKpiStrip({
  metrics,
  statuses = [],
  onFilterChange,
}: {
  metrics: GlobalManagerMetrics
  statuses?: readonly GlobalPackage["status"][]
  onFilterChange?: (target: GlobalKpiFilterTarget) => void
}) {
  const t = useTranslations("globalPackages")
  const format = useFormatter()
  const totalCountFormatted = format.number(metrics.totalCount)
  const manageableCountFormatted = format.number(metrics.manageableCount)
  const guardedTotalFormatted = format.number(metrics.protectedOrLinkedCount + metrics.invalidCount)
  const allActive = isGlobalKpiFilterActive(statuses, "all")
  const manageableActive = isGlobalKpiFilterActive(statuses, "manageable")
  const guardedActive = isGlobalKpiFilterActive(statuses, "guarded")

  function cardClasses(active: boolean) {
    return cn(
      "flex min-w-0 flex-col gap-1.5 rounded-md border p-4 text-left transition-colors focus-ring",
      onFilterChange ? "cursor-pointer hover:bg-muted/40" : "cursor-default",
      active ? "border-primary bg-primary/5" : "border-border bg-background",
    )
  }

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <button
        type="button"
        disabled={!onFilterChange}
        aria-pressed={allActive}
        aria-label={t("kpi.filterAllHint", { count: totalCountFormatted })}
        onClick={() => onFilterChange?.("all")}
        className={cardClasses(allActive)}
      >
        <div className="flex w-full items-center justify-between gap-2 text-caption text-muted-foreground">
          <span>{t("kpi.total")}</span>
          <PackageIcon className="size-4 shrink-0" aria-hidden="true" />
        </div>
        <div className="flex items-center justify-between gap-2">
          <p className="text-heading-lg tabular-nums text-foreground">
            {totalCountFormatted}
          </p>
          {allActive ? <Badge variant="outline">{t("kpi.filterActive")}</Badge> : null}
        </div>
        <p className="text-caption text-muted-foreground">{t("kpi.installedInPrefix")}</p>
      </button>

      <button
        type="button"
        disabled={!onFilterChange}
        aria-pressed={manageableActive}
        aria-label={t("kpi.filterManageableHint", { count: manageableCountFormatted })}
        onClick={() => onFilterChange?.("manageable")}
        className={cardClasses(manageableActive)}
      >
        <div className="flex w-full items-center justify-between gap-2 text-caption text-muted-foreground">
          <span>{t("kpi.manageable")}</span>
          <CheckCircle2Icon className="size-4 shrink-0" aria-hidden="true" />
        </div>
        <div className="flex items-center justify-between gap-2">
          <p className="text-heading-lg tabular-nums text-foreground">
            {manageableCountFormatted}
          </p>
          {manageableActive ? <Badge variant="outline">{t("kpi.filterActive")}</Badge> : null}
        </div>
        <p className="text-caption text-muted-foreground">{t("kpi.readyForActions")}</p>
      </button>

      <button
        type="button"
        disabled={!onFilterChange}
        aria-pressed={guardedActive}
        aria-label={t("kpi.filterGuardedHint", { count: guardedTotalFormatted })}
        onClick={() => onFilterChange?.("guarded")}
        className={cardClasses(guardedActive)}
      >
        <div className="flex w-full items-center justify-between gap-2 text-caption text-muted-foreground">
          <span>{t("kpi.protectedLinked")}</span>
          <ShieldIcon className="size-4 shrink-0" aria-hidden="true" />
        </div>
        <div className="flex items-center justify-between gap-2">
          <p className="text-heading-lg tabular-nums text-foreground">
            {format.number(metrics.protectedOrLinkedCount)}
          </p>
          {guardedActive ? <Badge variant="outline">{t("kpi.filterActive")}</Badge> : null}
        </div>
        <p className="text-caption text-muted-foreground">
          {metrics.invalidCount > 0
            ? t("kpi.invalidExtra", { count: format.number(metrics.invalidCount) })
            : t("kpi.viewOnly")}
        </p>
      </button>

      <div className="flex min-w-0 flex-col gap-1.5 rounded-md border border-border bg-background p-4">
        <div className="flex items-center justify-between gap-2 text-caption text-muted-foreground">
          <span>{t("kpi.activeVersion")}</span>
          <CpuIcon className="size-4 shrink-0" aria-hidden="true" />
        </div>
        <p className="truncate font-mono text-heading-lg tabular-nums text-foreground" title={metrics.version ?? undefined}>
          {metrics.version ?? t("unknown")}
        </p>
        <div>
          <Badge variant={metrics.available ? "success" : "outline"}>
            {t(metrics.available ? "kpi.available" : "kpi.unavailableBadge")}
          </Badge>
        </div>
      </div>
    </div>
  )
}
