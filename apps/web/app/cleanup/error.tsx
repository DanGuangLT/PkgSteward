"use client"

import { useTranslations } from "next-intl"
import { RouteErrorFallback } from "@/components/shared/route-error-fallback"

export default function CleanupError({ error, retry }: { error: unknown; retry: () => void }) {
  const t = useTranslations("fileOps.cleanup")
  return <RouteErrorFallback error={error} retry={retry} heading={t("title")} />
}
