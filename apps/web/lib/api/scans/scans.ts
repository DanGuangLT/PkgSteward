import "server-only"

import { apiFetch, apiFetchEnvelope } from "@/lib/api/client"
import { ApiError } from "@/lib/api/response"
import { scanPaths } from "@/lib/api/scans/scan-paths"
import type {
  ApiResponse,
  ScanJob,
  ScanRefreshProjectResult,
  ScanResult,
  ScanStart,
  ScanVerifyResult,
} from "@/lib/api/types"

export function startScan(): Promise<ApiResponse<ScanStart>> {
  return apiFetchEnvelope<ScanStart>(scanPaths.start, { method: "POST" })
}

export function getActiveScan(): Promise<ScanJob | null> {
  return apiFetch<ScanJob | null>(scanPaths.active, { method: "GET" })
}

export function getScan(id: string): Promise<ApiResponse<ScanJob>> {
  return apiFetchEnvelope<ScanJob>(scanPaths.job(id), { method: "GET" })
}

export function cancelScan(id: string): Promise<ApiResponse<ScanJob>> {
  return apiFetchEnvelope<ScanJob>(scanPaths.cancel(id), { method: "POST" })
}

export function refreshScannedProject(
  path: string,
  signal?: AbortSignal,
): Promise<ApiResponse<ScanRefreshProjectResult>> {
  return apiFetchEnvelope<ScanRefreshProjectResult>(scanPaths.refreshProject, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path }),
    signal,
  })
}

export function verifyLatestScan(signal?: AbortSignal): Promise<ApiResponse<ScanVerifyResult>> {
  return apiFetchEnvelope<ScanVerifyResult>(scanPaths.verify, { method: "POST", signal })
}

export async function getLatestScan(): Promise<ScanResult | null> {
  try {
    return await apiFetch<ScanResult>(scanPaths.latest, { method: "GET" })
  } catch (error) {
    if (error instanceof ApiError && error.statusCode === 404 && error.code === "NOT_FOUND") {
      return null
    }
    throw error
  }
}
