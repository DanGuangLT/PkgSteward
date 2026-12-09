import { test } from "node:test"
import assert from "node:assert/strict"
import {
  isDiskUsageLeaveGuardActive,
  isGlobalPackagesLeaveGuardActive,
  isPackageManagersLeaveGuardActive,
  isProjectAnalysisLeaveGuardActive,
} from "./leave-guard-state.ts"

test("isGlobalPackagesLeaveGuardActive activates during mutations, active jobs, or open previews", () => {
  assert.equal(isGlobalPackagesLeaveGuardActive({ phase: "idle", form: { preview: null } }), false)
  assert.equal(isGlobalPackagesLeaveGuardActive({ phase: "starting", form: { preview: null } }), true)
  assert.equal(isGlobalPackagesLeaveGuardActive({ phase: "tracking", form: { preview: null } }), true)
  assert.equal(isGlobalPackagesLeaveGuardActive({ phase: "lost", form: { preview: null } }), false)
  assert.equal(
    isGlobalPackagesLeaveGuardActive({ phase: "idle", form: { preview: { previewId: "p1" } } }),
    true,
  )
})

test("isPackageManagersLeaveGuardActive activates during pin jobs or open previews", () => {
  assert.equal(isPackageManagersLeaveGuardActive({ phase: "idle", form: { preview: null } }), false)
  assert.equal(isPackageManagersLeaveGuardActive({ phase: "starting", form: { preview: null } }), true)
  assert.equal(isPackageManagersLeaveGuardActive({ phase: "tracking", form: { preview: null } }), true)
  assert.equal(isPackageManagersLeaveGuardActive({ phase: "lost", form: { preview: null } }), false)
  assert.equal(
    isPackageManagersLeaveGuardActive({ phase: "idle", form: { preview: { previewId: "p2" } } }),
    true,
  )
})

test("isProjectAnalysisLeaveGuardActive activates only while starting or tracking", () => {
  assert.equal(isProjectAnalysisLeaveGuardActive({ phase: "idle" }), false)
  assert.equal(isProjectAnalysisLeaveGuardActive({ phase: "starting" }), true)
  assert.equal(isProjectAnalysisLeaveGuardActive({ phase: "tracking" }), true)
  assert.equal(isProjectAnalysisLeaveGuardActive({ phase: "lost" }), false)
})

test("isDiskUsageLeaveGuardActive activates only while starting or tracking", () => {
  assert.equal(isDiskUsageLeaveGuardActive({ phase: "idle" }), false)
  assert.equal(isDiskUsageLeaveGuardActive({ phase: "starting" }), true)
  assert.equal(isDiskUsageLeaveGuardActive({ phase: "tracking" }), true)
})
