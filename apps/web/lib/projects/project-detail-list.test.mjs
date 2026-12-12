import { test } from "node:test"
import assert from "node:assert/strict"
import {
  projectDetailHref, projectValueKnown, projectSectionIsComplete, projectAuditIsClean,
  createProjectDependencyBadgeReader, createProjectDependencyRowsReader, sortProjectAdvisories, projectAnalysisStatusKey,
} from "./project-detail-list.ts"
import { initialAnalysisState, trackAnalysis, failAnalysisRequest, beginAnalysisCancel } from "./project-analysis-policy.ts"
import { ApiError } from "../api/response.ts"

// Dữ liệu TEST không phải yêu cầu nghiệp vụ.
const section = { state: "complete", items: [], warningCodes: [], failureCode: null, checkedCount: 0, totalCount: 0 }
const job = { jobId: "TEST-job", status: "completed", stale: false, partial: false, checkedAt: "TEST-time", audit: section, outdated: section }

test("detail href roundtrips reserved characters, Windows and Unicode", () => {
  const path = "D:\\TEST\\Thư mục #&+%?\\a"
  const url = new URL(projectDetailHref(path), "http://localhost")
  assert.equal(url.pathname, "/projects")
  assert.deepEqual([...url.searchParams], [["path", path]])
  assert.equal(url.hash, "")
})

test("nullable values preserve known zero, false and empty text", () => {
  assert.equal(projectValueKnown(null), false)
  for (const value of [0, false, "", "0", 42]) assert.equal(projectValueKnown(value), true)
})

test("clean audit requires current complete zero findings, never unknown or partial coverage", () => {
  assert.equal(projectAuditIsClean(null), false)
  assert.equal(projectAuditIsClean(job), true)
  for (const state of ["pending", "running", "partial", "unavailable"]) {
    assert.equal(projectSectionIsComplete({ ...section, state }), false)
    assert.equal(projectAuditIsClean({ ...job, audit: { ...section, state } }), false)
  }
  for (const patch of [{ stale: true }, { partial: true }, { status: "running" }, { status: "failed" }, { status: "cancelled" }, { status: "timed_out" }, { checkedAt: null }]) {
    assert.equal(projectAuditIsClean({ ...job, ...patch }), false)
  }
  assert.equal(projectAuditIsClean({ ...job, audit: { ...section, items: [{ id: "TEST" }] } }), false)
  assert.equal(projectAuditIsClean({ ...job, audit: { ...section, failureCode: "REGISTRY_UNAVAILABLE" } }), false)
  assert.equal(projectSectionIsComplete({ ...section, warningCodes: ["DEPRECATED_VERSION"] }), true)
  assert.equal(projectSectionIsComplete(null), false)
})

test("badges use available findings including partial/stale findings; unknown never means clean", () => {
  const snapshot = { ...job, stale: true, partial: true,
    outdated: { ...section, state: "partial", items: [
      { name: "TEST-alias", registryName: "TEST-real", behindWanted: null, behindLatest: true, warning: "DEPRECATED_VERSION" },
      { name: "TEST-tag", registryName: "TEST-tag", behindWanted: null, behindLatest: null },
      { name: "TEST-deprecated", registryName: "TEST-deprecated", behindWanted: false, behindLatest: false, warning: "DEPRECATED_VERSION" },
    ] },
    audit: { ...section, state: "partial", items: [{ name: "TEST-real" }, { name: "TEST-transitive" }] },
  }
  const badges = createProjectDependencyBadgeReader(snapshot)
  assert.deepEqual(badges("TEST-alias"), { outdated: true, vulnerable: true })
  assert.deepEqual(badges("TEST-transitive"), { outdated: false, vulnerable: true })
  for (const name of ["TEST-tag", "TEST-deprecated", "TEST-unchecked"]) {
    assert.deepEqual(badges(name), { outdated: false, vulnerable: false })
  }
  assert.deepEqual(createProjectDependencyBadgeReader(null)("TEST-alias"), { outdated: false, vulnerable: false })
})

test("badge reader indexes each snapshot once and does no per-name list traversal", () => {
  let outdatedReads = 0, auditReads = 0
  const snapshot = { ...job,
    outdated: { ...section, get items() { outdatedReads++; return [{ name: "TEST-alias", registryName: "TEST-real", behindWanted: true }] } },
    audit: { ...section, get items() { auditReads++; return [{ name: "TEST-real" }] } },
  }
  const badges = createProjectDependencyBadgeReader(snapshot)
  for (let i = 0; i < 2000; i++) assert.deepEqual(badges("TEST-alias"), { outdated: true, vulnerable: true })
  assert.equal(outdatedReads, 1)
  assert.equal(auditReads, 1)
})

test("any registry target of an alias can add a vulnerability badge", () => {
  const targets = [
    { name: "TEST-alias", registryName: "TEST-vulnerable", behindWanted: true },
    { name: "TEST-alias", registryName: "TEST-healthy", behindWanted: false },
  ]
  for (const items of [targets, [...targets].reverse()]) {
    const badges = createProjectDependencyBadgeReader({ ...job,
      outdated: { ...section, items: [...items, { name: "TEST-other", registryName: "TEST-alias" }] },
      audit: { ...section, items: [{ name: "TEST-vulnerable" }] },
    })
    assert.deepEqual(badges("TEST-alias"), { outdated: true, vulnerable: true })
    assert.equal(badges("TEST-other").vulnerable, false)
  }
})

test("dependency rows match exact specs and group identical declarations", () => {
  const dependency = { name: "TEST-alias", lockedVersions: ["1.0.0", "2.0.0"], declarations: [
    { group: "dependencies", spec: "npm:TEST-one@^1", lockedVersions: ["1.0.0"] },
    { group: "devDependencies", spec: "npm:TEST-two@^2", lockedVersions: ["2.0.0"] },
    { group: "optionalDependencies", spec: "npm:TEST-one@^1", lockedVersions: ["1.0.0"] },
    { group: "peerDependencies", spec: "^3", lockedVersions: [] },
  ] }
  const older = { name: "TEST-alias", declaredSpec: "npm:TEST-one@^1", lockedVersions: ["1.0.0"], wanted: "1.5.0" }
  const newer = { name: "TEST-alias", declaredSpec: "npm:TEST-two@^2", lockedVersions: ["2.0.0"], wanted: "2.0.0" }
  const unrelated = { ...older, name: "TEST-unrelated", wanted: "1.9.0" }
  const readRows = createProjectDependencyRowsReader([newer, older, unrelated])

  assert.deepEqual(readRows(dependency), [
    { spec: "npm:TEST-one@^1", groups: ["dependencies", "optionalDependencies"], lockedVersions: ["1.0.0"], result: older },
    { spec: "npm:TEST-two@^2", groups: ["devDependencies"], lockedVersions: ["2.0.0"], result: newer },
    { spec: "^3", groups: ["peerDependencies"], lockedVersions: [], result: undefined },
  ])
})

test("pending and legacy analysis keep local locks without borrowing another spec's result", () => {
  const dependency = { name: "TEST-pkg", lockedVersions: ["1.0.0", "2.0.0"], declarations: [
    { group: "dependencies", spec: "^1", lockedVersions: ["1.0.0"] },
    { group: "devDependencies", spec: "^2", lockedVersions: ["2.0.0"] },
  ] }
  const partial = { name: "TEST-pkg", declaredSpec: "^1", lockedVersions: [], wanted: "1.5.0" }
  const legacy = { name: "TEST-pkg", lockedVersions: ["1.0.0"], wanted: "1.5.0" }
  const fromPartial = createProjectDependencyRowsReader([partial])
  const fromLegacy = createProjectDependencyRowsReader([legacy])
  assert.deepEqual(fromPartial(dependency).map(row => [row.lockedVersions, row.result]), [
    [[], partial], [["2.0.0"], undefined],
  ])
  assert.deepEqual(fromLegacy(dependency).map(row => [row.lockedVersions, row.result]), [
    [["1.0.0"], undefined], [["2.0.0"], undefined],
  ])
  const single = { ...dependency, lockedVersions: ["1.0.0"], declarations: [{ group: "dependencies", spec: "^1" }] }
  assert.equal(fromLegacy(single)[0].result, legacy)
  assert.deepEqual(createProjectDependencyRowsReader([])(single)[0].lockedVersions, ["1.0.0"])
})

test("preferLocalLocked prioritizes fresh local lockfile versions when stale analysis snapshot lags behind", () => {
  const dependency = {
    name: "TEST-pkg",
    lockedVersions: ["1.4.0", "2.1.0"],
    declarations: [
      { group: "dependencies", spec: "^1", lockedVersions: ["1.4.0"] },
      { group: "devDependencies", spec: "^2", lockedVersions: ["2.1.0"] },
    ],
  }
  const singleDep = {
    name: "TEST-single",
    lockedVersions: ["3.2.0"],
    declarations: [{ group: "dependencies", spec: "^3" }],
  }
  const staleItems = [
    { name: "TEST-pkg", declaredSpec: "^1", lockedVersions: ["1.0.0"], wanted: "1.4.0", latest: "2.0.0" },
    { name: "TEST-pkg", declaredSpec: "^2", lockedVersions: ["2.0.0"], wanted: "2.1.0", latest: "2.1.0" },
    { name: "TEST-single", declaredSpec: "^3", lockedVersions: ["3.0.0"], wanted: "3.2.0", latest: "3.2.0" },
  ]
  const defaultRows = createProjectDependencyRowsReader(staleItems)
  assert.deepEqual(defaultRows(dependency).map(row => row.lockedVersions), [["1.0.0"], ["2.0.0"]])
  assert.deepEqual(defaultRows(singleDep).map(row => row.lockedVersions), [["3.0.0"]])

  const freshLocalRows = createProjectDependencyRowsReader(staleItems, true)
  assert.deepEqual(freshLocalRows(dependency).map(row => row.lockedVersions), [["1.4.0"], ["2.1.0"]])
  assert.deepEqual(freshLocalRows(singleDep).map(row => row.lockedVersions), [["3.2.0"]])
})

test("severity sort is immutable and uses deterministic name/id ties", () => {
  const rows = [
    { id: "TEST-2", name: "TEST-a", severity: "high" }, { id: "TEST-unknown", name: "TEST-z", severity: "unknown" },
    { id: "TEST-1", name: "TEST-a", severity: "high" }, { id: "TEST-b", name: "TEST-b", severity: "high" },
    ...["info", "low", "moderate", "critical"].map(severity => ({ id: `TEST-${severity}`, name: "TEST", severity })),
  ]
  const frozen = Object.freeze(rows.map(Object.freeze))
  assert.deepEqual(sortProjectAdvisories(frozen).map(row => row.id), [
    "TEST-critical", "TEST-1", "TEST-2", "TEST-b", "TEST-moderate", "TEST-low", "TEST-info", "TEST-unknown",
  ])
  assert.equal(frozen[0].id, "TEST-2")
  assert.notEqual(sortProjectAdvisories(frozen), frozen)
})

test("status selector distinguishes starting, cancelling, untracked and lost", () => {
  const initial = initialAnalysisState()
  assert.equal(projectAnalysisStatusKey(initial), "status.idle")
  assert.equal(projectAnalysisStatusKey({ ...initial, phase: "starting" }), "status.starting")
  const tracking = trackAnalysis(initial, "TEST-job", "D:\\TEST")
  assert.equal(projectAnalysisStatusKey(tracking), "status.running")
  assert.equal(projectAnalysisStatusKey(beginAnalysisCancel(tracking)), "analysis.cancelling")
  const uncertain = failAnalysisRequest(beginAnalysisCancel(tracking), "cancel", new Error("TEST"))
  assert.equal(projectAnalysisStatusKey(uncertain), "analysis.cancelUnknown")
  assert.equal(projectAnalysisStatusKey(failAnalysisRequest(tracking, "poll", new ApiError(503, "TEST"))), "analysis.untracked")
  assert.equal(projectAnalysisStatusKey(failAnalysisRequest(tracking, "poll", new ApiError(404, "TEST"))), "status.lost")
  assert.equal(projectAnalysisStatusKey({ ...initial, job }), "status.completed")
  assert.equal(projectAnalysisStatusKey({ ...initial, job: { ...job, status: "running" } }), "analysis.untracked")
  assert.equal(projectAnalysisStatusKey({ ...initial, startUnknown: true }), "analysis.startUnknown")
})
