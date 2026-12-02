import { requestApi } from "../request.ts"
import { unwrapApiData } from "../response.ts"
import { scanPaths } from "./scan-paths.ts"
import type {
  ScanJob,
  ScanRefreshProjectResult,
  ScanStart,
  ScanVerifyResult,
} from "@/lib/api/types"

export async function startBrowserScan(signal?: AbortSignal): Promise<ScanStart> {
  return unwrapApiData(await requestApi<ScanStart>(`/api${scanPaths.start}`, { method: "POST", signal }))
}

export async function pollBrowserScan(id: string, signal?: AbortSignal): Promise<ScanJob> {
  return unwrapApiData(await requestApi<ScanJob>(`/api${scanPaths.job(id)}`, { method: "GET", signal }))
}

export async function cancelBrowserScan(id: string, signal?: AbortSignal): Promise<ScanJob> {
  return unwrapApiData(await requestApi<ScanJob>(`/api${scanPaths.cancel(id)}`, { method: "POST", signal }))
}

export async function refreshBrowserProject(
  path: string,
  signal?: AbortSignal,
): Promise<ScanRefreshProjectResult> {
  return unwrapApiData(await requestApi<ScanRefreshProjectResult>(`/api${scanPaths.refreshProject}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path }),
    signal,
  }))
}

export async function verifyBrowserScan(signal?: AbortSignal): Promise<ScanVerifyResult> {
  return unwrapApiData(await requestApi<ScanVerifyResult>(`/api${scanPaths.verify}`, {
    method: "POST",
    signal,
  }))
}
