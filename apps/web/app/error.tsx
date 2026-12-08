"use client"

import { RouteErrorFallback } from "@/components/shared/route-error-fallback"

export default function RootError({ error, retry }: { error: unknown; retry: () => void }) {
  return <RouteErrorFallback error={error} retry={retry} />
}
