import { test } from "node:test"
import assert from "node:assert/strict"
import { ApiError } from "./response.ts"
import { classifyScanLoadError, loadLatestScanState } from "./scan-load.ts"

test("classifyScanLoadError maps ApiError codes and unknown errors safely", () => {
  assert.equal(classifyScanLoadError(new ApiError(503, "Offline", "BACKEND_UNAVAILABLE")), "BACKEND_UNAVAILABLE")
  assert.equal(classifyScanLoadError(new ApiError(502, "Bad gateway", "INVALID_RESPONSE")), "INVALID_RESPONSE")
  assert.equal(classifyScanLoadError(new ApiError(429, "Slow down", "RATE_LIMITED")), "RATE_LIMITED")
  assert.equal(
    classifyScanLoadError(new ApiError(400, "Bad", "VALIDATION_ERROR", { reason: "PROJECT_DIR_MISSING" })),
    "PROJECT_DIR_MISSING",
  )
  assert.equal(classifyScanLoadError(new Error("raw crash")), "UNKNOWN")
})

test("loadLatestScanState distinguishes ready, empty (null), and backend-offline errors", async () => {
  const sampleScan = { scanId: "s1", finishedAt: "2026-12-08T00:00:00Z", partial: false, skippedCount: 0, roots: [], projects: [], orphanNodeModules: [] }
  assert.deepEqual(await loadLatestScanState(async () => sampleScan), { kind: "ready", data: sampleScan })
  assert.deepEqual(await loadLatestScanState(async () => null), { kind: "empty" })
  assert.deepEqual(
    await loadLatestScanState(async () => {
      throw new ApiError(503, "Backend is unavailable", "BACKEND_UNAVAILABLE")
    }),
    { kind: "error", code: "BACKEND_UNAVAILABLE" },
  )
  assert.deepEqual(
    await loadLatestScanState(async () => {
      throw new Error("socket hang up")
    }),
    { kind: "error", code: "UNKNOWN" },
  )
})
