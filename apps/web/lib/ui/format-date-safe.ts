import type { SettingsDateFormat } from "@/lib/settings/types"

export interface SafeDateTimeFormatOptions {
  dateStyle?: "full" | "long" | "medium" | "short"
  timeStyle?: "full" | "long" | "medium" | "short"
  year?: "numeric" | "2-digit"
  month?: "numeric" | "2-digit" | "long" | "short" | "narrow"
  day?: "numeric" | "2-digit"
  hour?: "numeric" | "2-digit"
  minute?: "numeric" | "2-digit"
  second?: "numeric" | "2-digit"
  weekday?: "long" | "short" | "narrow"
  hour12?: boolean
}

export interface DateTimeFormatterLike {
  dateTime: (value: Date, options?: SafeDateTimeFormatOptions) => string
}

export interface RelativeTimeFormatterLike {
  relativeTime: (value: Date, now?: Date) => string
}

export type DatePreferenceFormatterLike = DateTimeFormatterLike & RelativeTimeFormatterLike

export interface FormatDateWithPreferenceOptions {
  mode?: SettingsDateFormat
  absoluteOptions?: SafeDateTimeFormatOptions
  now?: string | number | Date | null
  fallback?: string
  dateOnly?: boolean
}

/** Parses string, epoch ms, or Date into a valid Date, returning null if empty or invalid. */
export function safeParseDate(value: string | number | Date | null | undefined): Date | null {
  if (value === null || value === undefined) return null
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null
    const parsed = new Date(value)
    return Number.isNaN(parsed.getTime()) ? null : parsed
  }
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (trimmed === "") return null
    const parsed = new Date(trimmed)
    return Number.isNaN(parsed.getTime()) ? null : parsed
  }
  return null
}

/** Formats a timestamp safely with fallback when input is missing, invalid, or rejected by Intl. */
export function safeFormatDateTime(
  formatter: DateTimeFormatterLike,
  value: string | number | Date | null | undefined,
  options?: SafeDateTimeFormatOptions,
  fallback = "—"
): string {
  const parsed = safeParseDate(value)
  if (parsed === null) return fallback
  try {
    return formatter.dateTime(parsed, options)
  } catch {
    return fallback
  }
}

/** Formats a relative timestamp safely with fallback when target or reference dates are invalid. */
export function safeFormatRelativeTime(
  formatter: RelativeTimeFormatterLike,
  value: string | number | Date | null | undefined,
  now?: string | number | Date | null | undefined,
  fallback = "—"
): string {
  const parsedValue = safeParseDate(value)
  if (parsedValue === null) return fallback
  const parsedNow = now === undefined ? undefined : safeParseDate(now)
  if (now !== undefined && parsedNow === null) return fallback
  try {
    return formatter.relativeTime(parsedValue, parsedNow ?? undefined)
  } catch {
    return fallback
  }
}

/** Formats a timestamp according to user `behavior.dateFormat` preference (`relative` | `absolute` | `iso`). */
export function formatDateWithPreference(
  formatter: DatePreferenceFormatterLike,
  value: string | number | Date | null | undefined,
  options: FormatDateWithPreferenceOptions = {},
): string {
  const {
    mode = "relative",
    absoluteOptions,
    now,
    fallback = "—",
    dateOnly = false,
  } = options
  const parsed = safeParseDate(value)
  if (parsed === null) return fallback

  if (mode === "iso") {
    try {
      const iso = parsed.toISOString()
      return dateOnly ? iso.slice(0, 10) : iso.replace(/\.\d{3}Z$/, "Z")
    } catch {
      return fallback
    }
  }

  if (mode === "absolute") {
    const resolvedOptions =
      absoluteOptions ?? (dateOnly ? { dateStyle: "medium" } : { dateStyle: "medium", timeStyle: "short" })
    return safeFormatDateTime(formatter, parsed, resolvedOptions, fallback)
  }

  return safeFormatRelativeTime(formatter, parsed, now, fallback)
}
