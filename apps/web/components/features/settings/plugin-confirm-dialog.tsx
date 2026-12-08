"use client"

import { AlertTriangleIcon, ShieldAlertIcon, Trash2Icon } from "lucide-react"
import { useEffect, useState } from "react"
import { useFormatter, useTranslations } from "next-intl"

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { isPreviewExpired } from "@/lib/settings/dialog-guards"
import type {
  PluginInstallPreviewResponse,
  PluginUninstallPreviewResponse,
} from "@/lib/settings/types"
import { safeFormatDateTime } from "@/lib/ui/format-date-safe"

export type PendingPluginAction =
  | { kind: "install"; data: PluginInstallPreviewResponse }
  | { kind: "uninstall"; data: PluginUninstallPreviewResponse }

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function getRiskReasonText(
  tConfirm: ReturnType<typeof useTranslations<"settings.confirmDialog">>,
  code: string,
  fallback: string
): string {
  switch (code) {
    case "PLUGIN_INSTALL_REMOTE":
      return tConfirm("riskReason.PLUGIN_INSTALL_REMOTE")
    case "PLUGIN_SANDBOX_SCRIPT":
      return tConfirm("riskReason.PLUGIN_SANDBOX_SCRIPT")
    case "PLUGIN_OVERWRITE":
      return tConfirm("riskReason.PLUGIN_OVERWRITE")
    case "PLUGIN_UNINSTALL":
      return tConfirm("riskReason.PLUGIN_UNINSTALL")
    default:
      return fallback
  }
}

export function PluginConfirmDialog({
  pending,
  submitting,
  errorMessage = null,
  onClose,
  onConfirm,
}: {
  pending: PendingPluginAction | null
  submitting: boolean
  errorMessage?: string | null
  onClose: () => void
  onConfirm: (acknowledgedRisks: string[]) => Promise<boolean>
}) {
  const t = useTranslations("settings.pluginDialog")
  const tConfirm = useTranslations("settings.confirmDialog")
  const tCommon = useTranslations("common")
  const format = useFormatter()
  const [acknowledged, setAcknowledged] = useState<string[]>([])
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!pending) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [pending])

  const reasons = pending?.data.risk.reasons ?? []
  const highRiskCodes = [
    ...new Set(reasons.filter((reason) => reason.level === "high").map((reason) => reason.code)),
  ]
  const missingHighAck = highRiskCodes.some((code) => !acknowledged.includes(code))
  const expired = isPreviewExpired(pending?.data.expiresAt, now)

  const handleOpenChange = (open: boolean) => {
    if (!open && !submitting) {
      setAcknowledged([])
      onClose()
    }
  }

  return (
    <AlertDialog open={pending !== null} onOpenChange={handleOpenChange}>
      <AlertDialogContent className="flex max-h-[88dvh] flex-col gap-5 overflow-hidden p-5 sm:max-w-2xl sm:p-8">
        <AlertDialogHeader className="shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <AlertDialogTitle>
              {pending?.kind === "uninstall" ? t("uninstallTitle") : t("installTitle")}
            </AlertDialogTitle>
            {pending && (
              <Badge
                variant={
                  pending.data.risk.level === "high"
                    ? "destructive"
                    : pending.data.risk.level === "medium"
                      ? "warning"
                      : "secondary"
                }
              >
                {tConfirm(`riskLevel.${pending.data.risk.level}`)}
              </Badge>
            )}
          </div>
          <AlertDialogDescription>
            {pending?.kind === "uninstall" ? t("uninstallDescription") : t("installDescription")}
          </AlertDialogDescription>
        </AlertDialogHeader>

        {pending && (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto">
            <div className="grid min-w-0 gap-2 rounded-md border border-border bg-muted/40 p-3 text-body-sm sm:grid-cols-2">
              <div className="min-w-0">
                <div className="text-caption text-muted-foreground">{t("nameLabel")}</div>
                <div className="font-semibold text-foreground [overflow-wrap:anywhere]">
                  {pending.data.pluginName}
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-caption text-muted-foreground">{t("idLabel")}</div>
                <div className="font-mono text-foreground [overflow-wrap:anywhere]">
                  {pending.data.pluginId}
                </div>
              </div>
              {pending.kind === "install" ? (
                <>
                  <div className="min-w-0">
                    <div className="text-caption text-muted-foreground">{t("formatLabel")}</div>
                    <div className="font-mono text-foreground">
                      {pending.data.format} ({pending.data.entryKind})
                    </div>
                  </div>
                  <div className="min-w-0">
                    <div className="text-caption text-muted-foreground">{t("packageSizeLabel")}</div>
                    <div className="font-mono text-foreground">
                      {pending.data.fileCount} · {formatBytes(pending.data.totalBytes)}
                    </div>
                  </div>
                  <div className="min-w-0 sm:col-span-2">
                    <div className="text-caption text-muted-foreground">{t("sourceLabel")}</div>
                    <div
                      className="truncate font-mono text-caption text-foreground"
                      title={pending.data.sourceLabel}
                    >
                      {pending.data.sourceLabel}
                    </div>
                  </div>
                </>
              ) : (
                <div className="min-w-0 sm:col-span-2">
                  <div className="text-caption text-muted-foreground">{t("targetDirLabel")}</div>
                  <div
                    className="truncate font-mono text-caption text-foreground"
                    title={pending.data.targetDir}
                  >
                    {pending.data.targetDir}
                  </div>
                </div>
              )}
            </div>

            {pending.kind === "uninstall" && pending.data.preinstalled && (
              <div className="flex min-w-0 items-start gap-2.5 rounded-md border border-warning/40 bg-warning-soft p-3 text-body-sm text-warning">
                <Trash2Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
                <span className="min-w-0 [overflow-wrap:anywhere]">{t("preinstalledUninstallHint")}</span>
              </div>
            )}

            {reasons.length > 0 && (
              <div className="flex min-w-0 flex-col gap-2">
                {reasons.map((reason) => {
                  const isHigh = reason.level === "high"
                  const checked = acknowledged.includes(reason.code)
                  return (
                    <div
                      key={reason.code}
                      className={
                        isHigh
                          ? "flex min-w-0 flex-col gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-body-sm text-destructive"
                          : "flex min-w-0 items-start gap-2.5 rounded-md border border-warning/40 bg-warning-soft p-3 text-body-sm text-warning"
                      }
                    >
                      <div className="flex min-w-0 items-start gap-2">
                        {isHigh ? (
                          <ShieldAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
                        ) : (
                          <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
                        )}
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <span className="font-mono text-caption font-semibold">{reason.code}</span>
                          <span className="[overflow-wrap:anywhere]">
                            {getRiskReasonText(tConfirm, reason.code, reason.message)}
                          </span>
                        </div>
                      </div>
                      {isHigh && (
                        <label className="flex cursor-pointer items-center gap-2.5 pt-1 text-foreground select-none">
                          <Checkbox
                            checked={checked}
                            onCheckedChange={(val) =>
                              setAcknowledged((prev) =>
                                val === true
                                  ? [...new Set([...prev, reason.code])]
                                  : prev.filter((item) => item !== reason.code)
                              )
                            }
                          />
                          <span className="text-body-sm font-medium">
                            {tConfirm("acknowledgeHighRisk")}
                          </span>
                        </label>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
            {pending.data.expiresAt && (
              <p className="text-caption text-muted-foreground">
                {tConfirm("expiresAt", {
                  time: safeFormatDateTime(format, pending.data.expiresAt, { timeStyle: "medium" }),
                })}
              </p>
            )}
            {expired && (
              <div
                role="alert"
                className="rounded-md border border-warning/40 bg-warning-soft p-3 text-body-sm text-warning"
              >
                {tConfirm("previewExpired")}
              </div>
            )}
            {errorMessage && (
              <div
                role="alert"
                className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-body-sm text-destructive [overflow-wrap:anywhere]"
              >
                {errorMessage}
              </div>
            )}
          </div>
        )}

        <AlertDialogFooter className="shrink-0">
          <AlertDialogCancel disabled={submitting} onClick={() => setAcknowledged([])}>
            {tCommon("cancel")}
          </AlertDialogCancel>
          <Button
            type="button"
            variant={pending?.kind === "uninstall" ? "destructive" : "default"}
            disabled={!pending || submitting || expired || missingHighAck}
            onClick={async () => {
              const ok = await onConfirm(acknowledged)
              if (ok) {
                setAcknowledged([])
              }
            }}
          >
            {submitting
              ? tCommon("loading")
              : pending?.kind === "uninstall"
                ? t("confirmUninstallCta")
                : t("confirmInstallCta")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
