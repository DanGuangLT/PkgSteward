import { safeParseDate } from "../ui/format-date-safe.ts"

/** Returns true when `expiresAt` parses to a valid timestamp at or before `nowMs`. */
export function isPreviewExpired(expiresAt: string | null | undefined, nowMs: number): boolean {
  const parsed = safeParseDate(expiresAt)
  if (parsed === null || !Number.isFinite(nowMs)) return false
  return parsed.getTime() <= nowMs
}

/** Guards Ctrl+, / Cmd+, against repeat/IME events, `/settings` route, open nested dialogs, or busy mutations. */
export function shouldToggleSettingsModalShortcut(input: {
  key: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
  repeat: boolean
  isComposing: boolean
  pathname: string | null | undefined
  hasOpenAlertDialog: boolean
  isBusy: boolean
}): boolean {
  if (input.repeat || input.isComposing) return false
  if (!(input.ctrlKey || input.metaKey) || input.altKey || input.shiftKey) return false
  if (input.key !== ",") return false
  if (input.pathname === "/settings") return false
  if (input.hasOpenAlertDialog || input.isBusy) return false
  return true
}

/** Guards Escape-to-cancel-preview against already handled, IME-composing, or auto-repeated key events. */
export function shouldAcceptEscapeCancelPreview(input: {
  key: string
  defaultPrevented: boolean
  isComposing: boolean
  repeat: boolean
}): boolean {
  return input.key === "Escape" && !input.defaultPrevented && !input.isComposing && !input.repeat
}
