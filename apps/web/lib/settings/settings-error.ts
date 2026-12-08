import { extractApiReason } from "../api/error-reason.ts"

export const SETTINGS_ERROR_CODE_KEYS = [
  "BACKEND_UNAVAILABLE",
  "CONFLICT",
  "VALIDATION_ERROR",
  "FORBIDDEN",
  "NOT_FOUND",
  "RATE_LIMITED",
  "PREVIEW_EXPIRED",
  "PREVIEW_NOT_FOUND",
  "INPUT_CHANGED",
  "PAYLOAD_TOO_LARGE",
  "INVALID_RESPONSE",
  "REQUEST_TIMEOUT",
  "NETWORK_ERROR",
] as const

export type SettingsErrorCodeKey = (typeof SETTINGS_ERROR_CODE_KEYS)[number]

const SETTINGS_ERROR_CODE_SET = new Set<string>(SETTINGS_ERROR_CODE_KEYS)

export type SettingsFallbackMessageKey =
  | "saveFailed"
  | "previewFailed"
  | "applyFailed"
  | "refreshFailed"

/** Returns `errorCodes.<CODE>` when the cause carries a known Settings error code, or null otherwise. */
export function resolveSettingsErrorCodeKey(
  error: unknown
): `errorCodes.${SettingsErrorCodeKey}` | null {
  const { code } = extractApiReason(error)
  if (SETTINGS_ERROR_CODE_SET.has(code)) {
    return `errorCodes.${code as SettingsErrorCodeKey}`
  }
  return null
}

/** Maps Settings API errors to a translation key under `settings`, avoiding raw `error.message` text. */
export function resolveSettingsErrorKey(
  error: unknown,
  fallbackKey: SettingsFallbackMessageKey
): `errorCodes.${SettingsErrorCodeKey}` | `messages.${SettingsFallbackMessageKey}` {
  return resolveSettingsErrorCodeKey(error) ?? `messages.${fallbackKey}`
}
