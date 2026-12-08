import { extractApiReason } from "./error-reason.ts"
import type { ScanResult } from "@/lib/api/types"

export type ScanLoadState<T = ScanResult> =
  | { kind: "ready"; data: T }
  | { kind: "empty" }
  | { kind: "error"; code: string }

/** Extracts an uppercase API error reason or code when loading scan/disk state fails. */
export function classifyScanLoadError(error: unknown): string {
  const { code } = extractApiReason(error)
  return code || "UNKNOWN"
}

/** Separates `null` (no scan yet) from thrown API/transport failures such as 503 offline errors. */
export async function loadLatestScanState<T>(
  loader: () => Promise<T | null>
): Promise<ScanLoadState<T>> {
  try {
    const data = await loader()
    return data === null ? { kind: "empty" } : { kind: "ready", data }
  } catch (error) {
    return {
      kind: "error",
      code: classifyScanLoadError(error),
    }
  }
}
