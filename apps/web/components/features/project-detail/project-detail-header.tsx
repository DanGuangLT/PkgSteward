"use client"

import {
  AlertTriangleIcon,
  ArrowUpCircleIcon,
  HardDriveIcon,
  LockIcon,
  LockOpenIcon,
  PackageIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  TerminalIcon,
} from "lucide-react"
import { useFormatter, useTranslations } from "next-intl"

import { DiskSize } from "@/components/features/disk-usage/disk-usage-items"
import { DisabledTooltip } from "@/components/shared/disabled-tooltip"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { useDateFormat } from "@/hooks/use-date-format"
import type { ProjectAnalysisJob, ProjectDetail } from "@/lib/api/types"
import { projectAuditIsClean } from "@/lib/projects/project-detail-list"
import type { ProjectDetailMetrics } from "@/lib/projects/project-metrics"

interface ProjectDetailHeaderProps {
  detail: ProjectDetail
  job: ProjectAnalysisJob | null
  metrics: ProjectDetailMetrics
  renderWarning(code: string): React.ReactNode
  analysisDisabledReason?: string | null
  analysisBusy?: boolean
  onStartAnalysis?: () => void
  onInspectDependencies?: () => void
  onInspectOutdated?: () => void
  onInspectAdvisories?: () => void
  onInspectScripts?: () => void
}

export function ProjectDetailHeader({
  detail,
  job,
  metrics,
  renderWarning,
  analysisDisabledReason = null,
  analysisBusy = false,
  onStartAnalysis,
  onInspectDependencies,
  onInspectOutdated,
  onInspectAdvisories,
  onInspectScripts,
}: ProjectDetailHeaderProps) {
  const t = useTranslations("projectDetail")
  const format = useFormatter()
  const { formatTimestamp } = useDateFormat()
  const manager = detail.manager === "unknown"
    ? t("summary.managerUnknown")
    : detail.manager === "ambiguous"
      ? t("summary.managerAmbiguous")
      : detail.manager
  const auditClean = job !== null && projectAuditIsClean(job)
  const extraWarnings = detail.warnings.filter((code) => code !== "REGISTRY_CONFIG_UNSUPPORTED")

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <section
        aria-label={t("summary.title")}
        className="min-w-0 space-y-4 rounded-md border border-border bg-card p-4 text-card-foreground md:p-6"
      >
        <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
          <div className="min-w-0 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-heading-lg [overflow-wrap:anywhere]">
                {detail.name ?? t("summary.unknown")}
              </h2>
              {detail.version ? (
                <Badge variant="outline" className="h-auto min-h-6 max-w-full py-1 font-mono leading-tight whitespace-normal [overflow-wrap:anywhere]">
                  v{detail.version}
                </Badge>
              ) : null}
            </div>
            <p className="font-mono text-caption text-muted-foreground [overflow-wrap:anywhere]">
              {detail.requestPath}
            </p>
          </div>
          <div className="flex shrink-0 flex-col items-start gap-2 md:items-end">
            <p className="text-caption text-muted-foreground">
              {t("summary.readAt")}{" "}
              <time dateTime={detail.readAt} className="font-medium text-foreground">
                {formatTimestamp(detail.readAt)}
              </time>
            </p>
            {onStartAnalysis ? (
              <DisabledTooltip reason={analysisDisabledReason}>
                <Button
                  type="button"
                  size="sm"
                  variant={job === null ? "default" : "secondary"}
                  disabled={Boolean(analysisDisabledReason) || analysisBusy}
                  className="h-auto min-h-9 whitespace-normal"
                  onClick={onStartAnalysis}
                >
                  {t(analysisBusy ? "status.starting" : job === null ? "analysis.headerStart" : "analysis.headerRecheck")}
                </Button>
              </DisabledTooltip>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">{manager}</Badge>
          {detail.packageManager ? (
            <Badge variant="outline" className="h-auto min-h-6 max-w-full py-1 font-mono leading-tight whitespace-normal [overflow-wrap:anywhere]">
              {detail.packageManager}
            </Badge>
          ) : null}
          {detail.lockfile ? (
            <Badge variant="success" className="h-auto min-h-6 max-w-full py-1 font-mono leading-tight whitespace-normal [overflow-wrap:anywhere]">
              <LockIcon aria-hidden="true" />
              {detail.lockfileScope === "workspace"
                ? t("summary.workspaceLockfile", { lockfile: detail.lockfile })
                : detail.lockfile}
            </Badge>
          ) : (
            <Badge variant="outline">
              <LockOpenIcon aria-hidden="true" />
              {t("summary.noLockfile")}
            </Badge>
          )}
          {detail.diskUsage !== null ? (
            <Badge variant="secondary" className="tabular-nums">
              <HardDriveIcon aria-hidden="true" />
              node_modules: <DiskSize bytes={detail.diskUsage.sizeBytes} />
            </Badge>
          ) : null}
        </div>

        {extraWarnings.length > 0 ? (
          <div className="space-y-1.5 rounded-md border border-warning/40 bg-warning-soft p-3 text-body-sm font-medium text-warning">
            {extraWarnings.map((code) => (
              <div key={code}>{renderWarning(code)}</div>
            ))}
          </div>
        ) : null}
      </section>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <button
          type="button"
          onClick={onInspectDependencies}
          className="flex min-w-0 cursor-pointer flex-col gap-1.5 rounded-md border border-border bg-card p-4 text-left transition-colors hover:border-foreground/30 focus-ring"
        >
          <div className="flex w-full items-center justify-between gap-2 text-caption text-muted-foreground">
            <span>{t("kpi.dependencies")}</span>
            <PackageIcon className="size-4 shrink-0" aria-hidden="true" />
          </div>
          <p className="text-heading-lg tabular-nums text-foreground">
            {format.number(metrics.dependencyCount)}
          </p>
          <p className="text-caption text-muted-foreground">{t("kpi.declaredInManifest")}</p>
        </button>

        <button
          type="button"
          onClick={() => {
            if (metrics.outdatedCount === null) {
              if (!analysisDisabledReason && !analysisBusy) onStartAnalysis?.()
              else onInspectDependencies?.()
              return
            }
            onInspectOutdated?.()
          }}
          className="flex min-w-0 cursor-pointer flex-col gap-1.5 rounded-md border border-border bg-card p-4 text-left transition-colors hover:border-foreground/30 focus-ring"
        >
          <div className="flex w-full items-center justify-between gap-2 text-caption text-muted-foreground">
            <span>{t("kpi.outdated")}</span>
            <ArrowUpCircleIcon className="size-4 shrink-0" aria-hidden="true" />
          </div>
          <p className="text-heading-lg tabular-nums text-foreground">
            {metrics.outdatedCount === null ? "—" : format.number(metrics.outdatedCount)}
          </p>
          <p className="text-caption text-muted-foreground">
            {metrics.outdatedCount === null
              ? (!analysisDisabledReason && onStartAnalysis ? `${t("kpi.notChecked")} · ${t("kpi.checkNowHint")}` : t("kpi.notChecked"))
              : metrics.outdatedCount === 0
                ? t("kpi.allUpToDate")
                : `${t("kpi.updatesAvailable")} · ${t("kpi.inspectHint")}`}
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            if (metrics.advisoryCount === null) {
              if (!analysisDisabledReason && !analysisBusy) onStartAnalysis?.()
              else onInspectAdvisories?.()
              return
            }
            onInspectAdvisories?.()
          }}
          className="flex min-w-0 cursor-pointer flex-col gap-1.5 rounded-md border border-border bg-card p-4 text-left transition-colors hover:border-foreground/30 focus-ring"
        >
          <div className="flex w-full items-center justify-between gap-2 text-caption text-muted-foreground">
            <span>{t("kpi.advisories")}</span>
            {metrics.criticalOrHighAdvisoryCount > 0 ? (
              <ShieldAlertIcon className="size-4 shrink-0" aria-hidden="true" />
            ) : auditClean ? (
              <ShieldCheckIcon className="size-4 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangleIcon className="size-4 shrink-0" aria-hidden="true" />
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-heading-lg tabular-nums text-foreground">
              {metrics.advisoryCount === null ? "—" : format.number(metrics.advisoryCount)}
            </p>
            {metrics.criticalOrHighAdvisoryCount > 0 ? (
              <Badge variant="destructive">
                {t("kpi.criticalHighBadge", { count: format.number(metrics.criticalOrHighAdvisoryCount) })}
              </Badge>
            ) : auditClean ? (
              <Badge variant="success">{t("kpi.cleanBadge")}</Badge>
            ) : null}
          </div>
          <p className="text-caption text-muted-foreground">
            {metrics.advisoryCount === null
              ? (!analysisDisabledReason && onStartAnalysis ? `${t("kpi.notChecked")} · ${t("kpi.checkNowHint")}` : t("kpi.notChecked"))
              : auditClean
                ? t("kpi.noAdvisories")
                : `${t("kpi.findingsFromAudit")} · ${t("kpi.inspectHint")}`}
          </p>
        </button>

        <button
          type="button"
          onClick={onInspectScripts}
          className="flex min-w-0 cursor-pointer flex-col gap-1.5 rounded-md border border-border bg-card p-4 text-left transition-colors hover:border-foreground/30 focus-ring"
        >
          <div className="flex w-full items-center justify-between gap-2 text-caption text-muted-foreground">
            <span>{t("kpi.scripts")}</span>
            <TerminalIcon className="size-4 shrink-0" aria-hidden="true" />
          </div>
          <p className="text-heading-lg tabular-nums text-foreground">
            {format.number(metrics.scriptCount)}
          </p>
          <p className="text-caption text-muted-foreground">{t("kpi.scriptsDeclared")}</p>
        </button>
      </div>
    </div>
  )
}
