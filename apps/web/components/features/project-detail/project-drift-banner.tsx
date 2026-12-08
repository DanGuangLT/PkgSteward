"use client"

import { AlertTriangleIcon, FolderSearchIcon, RefreshCwIcon } from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useEffect, useRef, useState } from "react"
import { useFormatter, useTranslations } from "next-intl"

import { ProjectErrorMessage } from "@/components/features/project-detail/project-error-message"
import { Button } from "@/components/ui/button"
import { useNavigationContinuity } from "@/hooks/use-navigation-continuity"
import { refreshBrowserProject, startBrowserScan } from "@/lib/api/scans/scan-browser"
import type { ScanDriftStatus } from "@/lib/api/types"
import { safeFormatDateTime } from "@/lib/ui/format-date-safe"

type DriftBannerFeedback = "unchanged" | "updated" | "removed" | "inaccessible" | "error" | "rescanError"

function driftReasonToErrorCode(reason: ScanDriftStatus): string {
  switch (reason) {
    case "missing_dir":
      return "PROJECT_DIR_MISSING"
    case "missing_manifest":
      return "MANIFEST_MISSING"
    case "invalid_manifest":
      return "MANIFEST_INVALID_JSON"
    case "changed_type":
      return "PROJECT_SYMLINK_REPLACED"
    case "inaccessible":
      return "MANIFEST_UNREADABLE"
  }
}

export function ProjectDriftBanner({
  path,
  errorCode,
  scanFinishedAt,
  backHref,
}: {
  path: string
  errorCode: string
  scanFinishedAt: string | null
  backHref: string
}) {
  const t = useTranslations("projectDetail")
  const format = useFormatter()
  const router = useRouter()
  const { bumpMutationEpoch } = useNavigationContinuity()
  const mountedRef = useRef(true)
  const [checking, setChecking] = useState(false)
  const [rescanning, setRescanning] = useState(false)
  const [feedback, setFeedback] = useState<DriftBannerFeedback | null>(null)
  const [resolvedCode, setResolvedCode] = useState<string | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const displayCode = resolvedCode ?? errorCode
  const hasValidScanTime = scanFinishedAt !== null && !Number.isNaN(Date.parse(scanFinishedAt))
  const busy = checking || rescanning

  async function handleRefreshProject() {
    if (busy) return
    setChecking(true)
    setFeedback(null)
    try {
      const result = await refreshBrowserProject(path)
      if (!mountedRef.current) return
      bumpMutationEpoch("scan")
      if (result.driftReason) {
        setResolvedCode(driftReasonToErrorCode(result.driftReason))
      }
      setFeedback(result.status)
      router.refresh()
    } catch {
      if (!mountedRef.current) return
      setFeedback("error")
    } finally {
      if (mountedRef.current) setChecking(false)
    }
  }

  async function handleRescanMachine() {
    if (busy) return
    setRescanning(true)
    setFeedback(null)
    try {
      await startBrowserScan()
      if (!mountedRef.current) return
      bumpMutationEpoch("scan")
      router.push("/")
    } catch {
      if (!mountedRef.current) return
      setFeedback("rescanError")
    } finally {
      if (mountedRef.current) setRescanning(false)
    }
  }

  return (
    <section
      role="alert"
      aria-label={t("drift.title")}
      className="min-w-0 space-y-4 rounded-md border border-warning/40 bg-warning-soft p-4 text-body-sm text-warning md:p-6"
    >
      <div className="space-y-2">
        <h2 className="flex items-center gap-2 text-heading-md text-warning">
          <AlertTriangleIcon aria-hidden="true" className="size-5 shrink-0" />
          <span>{t("drift.title")}</span>
        </h2>
        <ProjectErrorMessage code={displayCode} />
      </div>

      <div className="space-y-1.5 rounded-md border border-border bg-background p-3 text-caption text-muted-foreground">
        <p className="font-medium text-foreground">{t("drift.pathLabel")}</p>
        <p className="font-mono text-foreground [overflow-wrap:anywhere]">{path}</p>
        {hasValidScanTime ? (
          <p>
            {t("drift.scannedAt")}{" "}
            <time dateTime={scanFinishedAt} className="font-medium text-foreground">
              {safeFormatDateTime(format, scanFinishedAt, { dateStyle: "medium", timeStyle: "short" })}
            </time>
          </p>
        ) : null}
      </div>

      {feedback ? (
        <p role="status" aria-live="polite" className="font-medium text-warning">
          {t(`drift.results.${feedback}`)}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="secondary"
          disabled={busy}
          aria-busy={checking}
          onClick={() => { void handleRefreshProject() }}
        >
          <RefreshCwIcon
            data-icon="inline-start"
            aria-hidden="true"
            className={checking ? "animate-spin motion-reduce:animate-none" : undefined}
          />
          {t(checking ? "drift.actions.refreshingProject" : "drift.actions.refreshProject")}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          aria-busy={rescanning}
          onClick={() => { void handleRescanMachine() }}
        >
          <FolderSearchIcon data-icon="inline-start" aria-hidden="true" />
          {t(rescanning ? "drift.actions.rescanningMachine" : "drift.actions.rescanMachine")}
        </Button>
        <Button asChild variant="outline">
          <Link href={backHref} prefetch={false}>
            {t("drift.actions.backToList")}
          </Link>
        </Button>
      </div>
    </section>
  )
}
