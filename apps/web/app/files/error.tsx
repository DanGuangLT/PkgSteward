"use client"

import { useTranslations } from "next-intl"
import { RouteErrorFallback } from "@/components/shared/route-error-fallback"

export default function FilesError({ error, retry }: { error: unknown; retry: () => void }) {
  const t = useTranslations("fileOps.files")
  return <RouteErrorFallback error={error} retry={retry} heading={t("title")} />
}
