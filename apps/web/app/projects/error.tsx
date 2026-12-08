"use client"

import { useTranslations } from "next-intl"
import { RouteErrorFallback } from "@/components/shared/route-error-fallback"

export default function ProjectsError({ error, retry }: { error: unknown; retry: () => void }) {
  const t = useTranslations("projectDetail")
  return <RouteErrorFallback error={error} retry={retry} heading={t("title")} />
}
