"use client"

import { AlertTriangleIcon, RefreshCwIcon, ShieldAlertIcon, Trash2Icon } from "lucide-react"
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
import type { SettingsPreviewResponse } from "@/lib/settings/types"
import { safeFormatDateTime } from "@/lib/ui/format-date-safe"

function formatPreviewValue(val: unknown): string {
  if (val === null) return "null"
  if (val === undefined) return "—"
  if (typeof val === "string") return val === "" ? '""' : val
  return JSON.stringify(val)
}

function getRiskReasonText(
  t: ReturnType<typeof useTranslations<"settings.confirmDialog">>,
  code: string,
  fallback: string
): string {
  switch (code) {
    case "BROAD_SCAN_ROOTS":
      return t("riskReason.BROAD_SCAN_ROOTS")
    case "PLUGINS_LOCAL_ENABLED":
      return t("riskReason.PLUGINS_LOCAL_ENABLED")
    case "EXTERNAL_ENDPOINTS_CHANGED":
      return t("riskReason.EXTERNAL_ENDPOINTS_CHANGED")
    case "SCAN_SCOPE_CHANGED":
      return t("riskReason.SCAN_SCOPE_CHANGED")
    case "SERVER_RESTART_REQUIRED":
      return t("riskReason.SERVER_RESTART_REQUIRED")
    case "SETTINGS_RESET":
      return t("riskReason.SETTINGS_RESET")
    case "PLUGIN_INSTALL_REMOTE":
      return t("riskReason.PLUGIN_INSTALL_REMOTE")
    case "PLUGIN_SANDBOX_SCRIPT":
      return t("riskReason.PLUGIN_SANDBOX_SCRIPT")
    case "PLUGIN_OVERWRITE":
      return t("riskReason.PLUGIN_OVERWRITE")
    case "PLUGIN_UNINSTALL":
      return t("riskReason.PLUGIN_UNINSTALL")
    default:
      return fallback
  }
}

export function SettingsConfirmDialog({
  preview,
  submitting,
  errorMessage = null,
  onClose,
  onConfirm,
}: {
  preview: SettingsPreviewResponse | null
  submitting: boolean
  errorMessage?: string | null
  onClose: () => void
  onConfirm: (acknowledgedRisks: string[]) => Promise<boolean>
}) {
  const t = useTranslations("settings.confirmDialog")
  const tCommon = useTranslations("common")
  const format = useFormatter()
  const [acknowledged, setAcknowledged] = useState<string[]>([])
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!preview) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [preview])

  const highRiskCodes = [
    ...new Set(
      (preview?.risk.reasons ?? [])
        .filter((reason) => reason.level === "high")
        .map((reason) => reason.code)
    ),
  ]
  const missingHighAck = highRiskCodes.some((code) => !acknowledged.includes(code))
  const expired = isPreviewExpired(preview?.expiresAt, now)

  const handleOpenChange = (open: boolean) => {
    if (!open && !submitting) {
      setAcknowledged([])
      onClose()
    }
  }

  return (
    <AlertDialog open={preview !== null} onOpenChange={handleOpenChange}>
      <AlertDialogContent className="flex max-h-[88dvh] flex-col gap-5 overflow-hidden p-5 sm:max-w-4xl sm:p-8">
        <AlertDialogHeader className="shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <AlertDialogTitle>
              {preview?.action === "import"
                ? t("importTitle")
                : preview?.action === "reset"
                  ? t("resetTitle")
                  : t("updateTitle")}
            </AlertDialogTitle>
            {preview && (
              <Badge
                variant={
                  preview.risk.level === "high"
                    ? "destructive"
                    : preview.risk.level === "medium"
                      ? "warning"
                      : "secondary"
                }
              >
                {t(`riskLevel.${preview.risk.level}`)}
              </Badge>
            )}
          </div>
          <AlertDialogDescription>{t("description")}</AlertDialogDescription>
        </AlertDialogHeader>

        {preview && (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto">
            {preview.clearsScanCache && (
              <div className="flex min-w-0 items-start gap-2.5 rounded-md border border-warning/40 bg-warning-soft p-3 text-body-sm text-warning">
                <Trash2Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
                <span className="min-w-0 [overflow-wrap:anywhere]">{t("clearsScanCache")}</span>
              </div>
            )}

            {preview.restartRequiredFields.length > 0 && (
              <div className="flex min-w-0 items-start gap-2.5 rounded-md border border-warning/40 bg-warning-soft p-3 text-body-sm text-warning">
                <RefreshCwIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {t("restartRequired", {
                    fields: preview.restartRequiredFields.join(", "),
                  })}
                </span>
              </div>
            )}

            {preview.risk.reasons.length > 0 && (
              <div className="flex min-w-0 flex-col gap-2">
                {preview.risk.reasons.map((reason) => {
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
                            {getRiskReasonText(t, reason.code, reason.message)}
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
                          <span className="text-body-sm font-medium">{t("acknowledgeHighRisk")}</span>
                        </label>
                      )}
                    </div>
                  )
                })}
              </div>
            )}

            <div className="flex min-w-0 flex-col gap-2">
              <div className="text-body-sm font-semibold text-foreground">
                {t("changesTitle", { count: preview.changes.length })}
              </div>
              {preview.changes.length === 0 ? (
                <p className="rounded-md border border-border bg-muted/50 p-3 text-body-sm text-muted-foreground">
                  {t("noChanges")}
                </p>
              ) : (
                <div className="max-h-72 min-w-0 overflow-auto rounded-md border border-border">
                  <table className="w-full text-left text-caption">
                    <thead className="border-b border-border bg-muted/60 text-muted-foreground">
                      <tr>
                        <th className="whitespace-nowrap px-3 py-2 font-semibold">{t("colField")}</th>
                        <th className="whitespace-nowrap px-3 py-2 font-semibold">{t("colBefore")}</th>
                        <th className="whitespace-nowrap px-3 py-2 font-semibold">{t("colAfter")}</th>
                        <th className="whitespace-nowrap px-3 py-2 font-semibold">{t("colEffect")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {preview.changes.map((item) => {
                        const beforeText = formatPreviewValue(item.before)
                        const afterText = formatPreviewValue(item.after)
                        return (
                          <tr key={item.path}>
                            <td className="px-3 py-2 font-mono text-foreground [overflow-wrap:anywhere]">
                              {item.path}
                            </td>
                            <td
                              className="max-w-44 truncate px-3 py-2 font-mono text-muted-foreground"
                              title={beforeText}
                            >
                              {beforeText}
                            </td>
                            <td
                              className="max-w-44 truncate px-3 py-2 font-mono font-semibold text-foreground"
                              title={afterText}
                            >
                              {afterText}
                            </td>
                            <td className="w-px whitespace-nowrap px-3 py-2">
                              <Badge
                                variant={
                                  item.effect === "restart-required"
                                    ? "warning"
                                    : item.effect === "hot-reload"
                                      ? "success"
                                      : "secondary"
                                }
                              >
                                {t(`effect.${item.effect}`)}
                              </Badge>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {preview.expiresAt && (
                <p className="text-caption text-muted-foreground">
                  {t("expiresAt", {
                    time: safeFormatDateTime(format, preview.expiresAt, { timeStyle: "medium" }),
                  })}
                </p>
              )}
              {expired && (
                <div
                  role="alert"
                  className="rounded-md border border-warning/40 bg-warning-soft p-3 text-body-sm text-warning"
                >
                  {t("previewExpired")}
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
          </div>
        )}

        <AlertDialogFooter className="shrink-0">
          <AlertDialogCancel disabled={submitting} onClick={() => setAcknowledged([])}>
            {tCommon("cancel")}
          </AlertDialogCancel>
          <Button
            type="button"
            disabled={!preview || submitting || expired || preview.changes.length === 0 || missingHighAck}
            onClick={async () => {
              const ok = await onConfirm(acknowledged)
              if (ok) {
                setAcknowledged([])
              }
            }}
          >
            {submitting ? tCommon("loading") : tCommon("confirm")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
