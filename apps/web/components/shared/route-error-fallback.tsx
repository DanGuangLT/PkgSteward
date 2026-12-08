"use client"

import { AlertTriangleIcon, HomeIcon, RefreshCwIcon } from "lucide-react"
import Link from "next/link"
import { useEffect } from "react"
import { useTranslations } from "next-intl"

import { Container } from "@/components/layout/container"
import { Button } from "@/components/ui/button"

function readErrorDigest(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("digest" in error)) {
    return null
  }
  const digest = (error as { digest?: unknown }).digest
  return typeof digest === "string" && digest.trim() !== "" ? digest.trim() : null
}

export function RouteErrorFallback({
  error,
  retry,
  heading,
}: {
  error: unknown
  retry: () => void
  heading?: string
}) {
  const t = useTranslations("routeError")
  const digest = readErrorDigest(error)

  useEffect(() => {
    console.error(error)
  }, [error])

  return (
    <Container className="flex min-w-0 flex-1 flex-col gap-6 py-8 md:py-12 lg:py-16">
      <h1 className="text-heading-xl">{heading ?? t("title")}</h1>
      <div
        role="alert"
        className="flex min-w-0 flex-col gap-4 rounded-md border border-warning/40 bg-warning-soft p-5 text-body-sm text-warning"
      >
        <div className="flex min-w-0 items-start gap-3">
          <AlertTriangleIcon className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
          <div className="min-w-0 space-y-1.5">
            {heading ? <p className="font-semibold text-foreground">{t("title")}</p> : null}
            <p className="text-foreground">{t("description")}</p>
            {digest ? (
              <p className="font-mono text-caption text-muted-foreground">{t("digest", { digest })}</p>
            ) : null}
          </div>
        </div>
        <div className="flex flex-wrap gap-3">
          <Button type="button" variant="secondary" onClick={() => retry()}>
            <RefreshCwIcon className="size-4" aria-hidden="true" />
            {t("retry")}
          </Button>
          <Button asChild variant="outline">
            <Link href="/" prefetch={false}>
              <HomeIcon className="size-4" aria-hidden="true" />
              {t("goHome")}
            </Link>
          </Button>
        </div>
      </div>
    </Container>
  )
}
