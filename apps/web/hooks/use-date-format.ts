"use client"

import { useCallback } from "react"
import { useFormatter, useNow } from "next-intl"

import { useSettingsBehaviorOptional } from "@/components/settings/settings-provider"
import type { SettingsDateFormat } from "@/lib/settings/types"
import {
  formatDateWithPreference,
  type FormatDateWithPreferenceOptions,
} from "@/lib/ui/format-date-safe"

/**
 * Formats timestamps reactively according to `behavior.dateFormat` (`relative` | `absolute` | `iso`),
 * using a shared SSR/client-safe `useNow()` reference clock for relative mode.
 */
export function useDateFormat(): {
  dateFormat: SettingsDateFormat
  formatTimestamp: (
    value: string | number | Date | null | undefined,
    options?: Omit<FormatDateWithPreferenceOptions, "mode">,
  ) => string
} {
  const format = useFormatter()
  const now = useNow({ updateInterval: 60_000 })
  const behavior = useSettingsBehaviorOptional()
  const dateFormat: SettingsDateFormat = behavior?.dateFormat ?? "relative"

  const formatTimestamp = useCallback(
    (
      value: string | number | Date | null | undefined,
      options?: Omit<FormatDateWithPreferenceOptions, "mode">,
    ) =>
      formatDateWithPreference(format, value, {
        mode: dateFormat,
        now: options?.now ?? now,
        absoluteOptions: options?.absoluteOptions,
        fallback: options?.fallback,
        dateOnly: options?.dateOnly,
      }),
    [dateFormat, format, now],
  )

  return { dateFormat, formatTimestamp }
}
