"use client"

import { AlertTriangleIcon } from "lucide-react"
import { useTranslations } from "next-intl"

import type messages from "@/messages/vi.json"

export function ProjectErrorMessage({
  code,
  tone = "warning",
}: {
  code: string
  tone?: "warning" | "destructive"
}) {
  const t = useTranslations("projectDetail")
  const key = `errors.${code}` as `errors.${keyof typeof messages.projectDetail.errors}`
  return (
    <p className={tone === "destructive" ? "font-medium text-destructive" : "font-medium text-warning"}>
      <AlertTriangleIcon aria-hidden="true" className="mr-1.5 inline size-4" />
      {t(t.has(key) ? key : "errors.UNKNOWN")}
    </p>
  )
}
