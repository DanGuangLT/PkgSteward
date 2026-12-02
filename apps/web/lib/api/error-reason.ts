import { ApiError } from "./response.ts"

const REASON_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/
const GENERIC_API_CODES = new Set([
  "VALIDATION_ERROR",
  "NOT_FOUND",
  "FORBIDDEN",
  "CONFLICT",
  "HTTP_EXCEPTION",
])

export const DRIFT_ERROR_CODES = [
  "PROJECT_DIR_MISSING",
  "MANIFEST_MISSING",
  "MANIFEST_INVALID_JSON",
  "MANIFEST_UNREADABLE",
  "PROJECT_SYMLINK_REPLACED",
  "PROJECT_NOT_SCANNED",
] as const

const DRIFT_ERROR_SET: ReadonlySet<string> = new Set(DRIFT_ERROR_CODES)

export interface ExtractedApiReason {
  code: string
  reason: string | null
  statusCode?: number
}

/** Extracts a bounded UPPER_SNAKE_CASE `details.reason` and promotes it when `ApiError.code` is missing or generic. */
export function extractApiReason(cause: unknown): ExtractedApiReason {
  if (!(cause instanceof ApiError)) {
    return { code: "UNKNOWN", reason: null }
  }
  const details = cause.details
  const rawReason =
    typeof details === "object" && details !== null && "reason" in details
      ? details.reason
      : undefined
  const reason =
    typeof rawReason === "string" && REASON_PATTERN.test(rawReason)
      ? rawReason
      : null
  const rawCode = cause.code && cause.code.length > 0 ? cause.code : null
  const code =
    (!rawCode || GENERIC_API_CODES.has(rawCode)) && reason !== null
      ? reason
      : rawCode ?? "UNKNOWN"
  return { code, reason, statusCode: cause.statusCode }
}

/** Returns true when `code` represents a filesystem drift or scan-mismatch condition. */
export function isDriftErrorCode(code: string | null | undefined): boolean {
  return typeof code === "string" && DRIFT_ERROR_SET.has(code)
}

/** Shows the npm 12 allowScripts notice only when the project uses npm. */
export function shouldShowNpm12TrustNotice(
  context: { manager?: string | null } | null | undefined,
): boolean {
  return Boolean(context && context.manager === "npm")
}
