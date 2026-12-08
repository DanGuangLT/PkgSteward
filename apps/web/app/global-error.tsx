"use client"

import { AlertTriangleIcon, HomeIcon, RefreshCwIcon } from "lucide-react"
import Link from "next/link"
import { useEffect, useSyncExternalStore } from "react"

import { resolveGlobalErrorCopy } from "@/lib/ui/global-error-copy"

import "@/app/globals.css"

const subscribeNoop = () => () => {}
const getServerCookie = () => ""
const getClientCookie = () => (typeof document === "undefined" ? "" : document.cookie)

export default function GlobalError({
  error,
  retry,
}: {
  error: unknown
  retry: () => void
}) {
  const cookieHeader = useSyncExternalStore(subscribeNoop, getClientCookie, getServerCookie)
  const copy = resolveGlobalErrorCopy(cookieHeader)

  useEffect(() => {
    console.error(error)
  }, [error])

  return (
    <html lang={copy.lang} data-theme="default">
      <body className="flex min-h-dvh flex-col items-center justify-center bg-background p-6 text-foreground">
        <title>{copy.title}</title>
        <main className="flex w-full max-w-lg flex-col gap-4 rounded-xl border border-border bg-card p-6 text-card-foreground shadow-modal">
          <div role="alert" className="flex items-start gap-3">
            <AlertTriangleIcon className="mt-0.5 size-5 shrink-0 text-warning" aria-hidden="true" />
            <div className="min-w-0 space-y-1.5">
              <h1 className="text-heading-lg text-foreground">{copy.title}</h1>
              <p className="text-body-sm text-muted-foreground">{copy.description}</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-3 pt-1">
            <button
              type="button"
              onClick={() => retry()}
              className="inline-flex h-10 cursor-pointer items-center justify-center gap-2 rounded-md border border-border bg-secondary px-4 text-button text-secondary-foreground transition-colors focus-ring hover:bg-secondary/80"
            >
              <RefreshCwIcon className="size-4" aria-hidden="true" />
              {copy.retryLabel}
            </button>
            <Link
              href="/"
              prefetch={false}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-md border border-border bg-background px-4 text-button text-foreground transition-colors focus-ring hover:bg-muted"
            >
              <HomeIcon className="size-4" aria-hidden="true" />
              {copy.goHomeLabel}
            </Link>
          </div>
        </main>
      </body>
    </html>
  )
}
