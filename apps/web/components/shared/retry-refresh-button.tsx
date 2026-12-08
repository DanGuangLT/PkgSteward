"use client"

import { RefreshCwIcon } from "lucide-react"
import { useRouter } from "next/navigation"
import { useTransition } from "react"
import { useTranslations } from "next-intl"

import { Button } from "@/components/ui/button"

export function RetryRefreshButton({
  label,
  variant = "secondary",
  size = "default",
}: {
  label?: string
  variant?: "default" | "secondary" | "outline" | "ghost"
  size?: "default" | "sm"
}) {
  const tCommon = useTranslations("common")
  const router = useRouter()
  const [isPending, startTransition] = useTransition()

  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      disabled={isPending}
      aria-busy={isPending}
      onClick={() => {
        startTransition(() => {
          router.refresh()
        })
      }}
    >
      <RefreshCwIcon className={isPending ? "size-4 animate-spin" : "size-4"} aria-hidden="true" />
      {label ?? tCommon("retry")}
    </Button>
  )
}
