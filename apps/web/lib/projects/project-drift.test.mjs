import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { DRIFT_ERROR_CODES } from "../api/error-reason.ts"
import { resolveProjectDriftState } from "./project-drift.ts"

const WEB_ROOT = new URL("../../", import.meta.url)
const readJson = (path) => JSON.parse(readFileSync(new URL(path, WEB_ROOT), "utf8"))
const readSource = (path) => readFileSync(new URL(path, WEB_ROOT), "utf8")

test("resolveProjectDriftState blocks and locks destructive tabs for all drift codes when detail failed to load", () => {
  for (const code of DRIFT_ERROR_CODES) {
    assert.deepEqual(
      resolveProjectDriftState({
        detailLoaded: false,
        detailError: code,
        contextError: null,
        hasScannedProject: true,
      }),
      {
        isDriftBlocked: true,
        primaryCode: code,
        hideRunner: true,
        lockDestructiveTabs: true,
      },
      `detailError=${code}`,
    )

    assert.deepEqual(
      resolveProjectDriftState({
        detailLoaded: false,
        detailError: "NOT_FOUND",
        contextError: code,
        hasScannedProject: false,
      }),
      {
        isDriftBlocked: true,
        primaryCode: code,
        hideRunner: true,
        lockDestructiveTabs: true,
      },
      `contextError=${code}`,
    )
  }
})

test("resolveProjectDriftState prioritizes drift detailError over drift contextError", () => {
  assert.deepEqual(
    resolveProjectDriftState({
      detailLoaded: false,
      detailError: "MANIFEST_MISSING",
      contextError: "PROJECT_DIR_MISSING",
      hasScannedProject: true,
    }),
    {
      isDriftBlocked: true,
      primaryCode: "MANIFEST_MISSING",
      hideRunner: true,
      lockDestructiveTabs: true,
    },
  )
})

test("resolveProjectDriftState does not mark transient or backend outage errors as drift", () => {
  for (const code of ["BACKEND_UNAVAILABLE", "RATE_LIMITED", "INVALID_RESPONSE", "INTERNAL_SERVER_ERROR", "FORBIDDEN", "UNKNOWN"]) {
    assert.deepEqual(
      resolveProjectDriftState({
        detailLoaded: false,
        detailError: code,
        contextError: code,
        hasScannedProject: false,
      }),
      {
        isDriftBlocked: false,
        primaryCode: code,
        hideRunner: true,
        lockDestructiveTabs: false,
      },
      `non-drift code=${code}`,
    )
  }
})

test("resolveProjectDriftState keeps healthy project unblocked even when runner context has non-drift error", () => {
  assert.deepEqual(
    resolveProjectDriftState({
      detailLoaded: true,
      detailError: null,
      contextError: null,
      hasScannedProject: true,
    }),
    {
      isDriftBlocked: false,
      primaryCode: null,
      hideRunner: false,
      lockDestructiveTabs: false,
    },
  )

  assert.deepEqual(
    resolveProjectDriftState({
      detailLoaded: true,
      detailError: null,
      contextError: "CONFIG_UNSUPPORTED",
      hasScannedProject: true,
    }),
    {
      isDriftBlocked: false,
      primaryCode: "CONFIG_UNSUPPORTED",
      hideRunner: false,
      lockDestructiveTabs: false,
    },
  )
})

test("resolveProjectDriftState hides runner if context reports drift even after detail loaded", () => {
  assert.deepEqual(
    resolveProjectDriftState({
      detailLoaded: true,
      detailError: null,
      contextError: "PROJECT_DIR_MISSING",
      hasScannedProject: true,
    }),
    {
      isDriftBlocked: false,
      primaryCode: "PROJECT_DIR_MISSING",
      hideRunner: true,
      lockDestructiveTabs: false,
    },
  )
})

test("W1.5 i18n keys exist symmetrically in vi.json and en.json", () => {
  const vi = readJson("messages/vi.json")
  const en = readJson("messages/en.json")

  for (const [locale, catalog] of [["vi", vi], ["en", en]]) {
    assert.equal(typeof catalog.projectDetail?.drift?.title, "string", `${locale} projectDetail.drift.title`)
    assert.equal(typeof catalog.projectDetail?.drift?.pathLabel, "string", `${locale} projectDetail.drift.pathLabel`)
    assert.equal(typeof catalog.projectDetail?.drift?.scannedAt, "string", `${locale} projectDetail.drift.scannedAt`)
    for (const actionKey of ["refreshProject", "refreshingProject", "rescanMachine", "rescanningMachine", "backToList"]) {
      assert.equal(typeof catalog.projectDetail?.drift?.actions?.[actionKey], "string", `${locale} projectDetail.drift.actions.${actionKey}`)
    }
    for (const resultKey of ["unchanged", "updated", "removed", "inaccessible", "error", "rescanError"]) {
      assert.equal(typeof catalog.projectDetail?.drift?.results?.[resultKey], "string", `${locale} projectDetail.drift.results.${resultKey}`)
    }
    assert.equal(typeof catalog.projects?.drift?.title, "string", `${locale} projects.drift.title`)
    assert.equal(typeof catalog.projects?.drift?.description, "string", `${locale} projects.drift.description`)
    assert.equal(typeof catalog.projects?.drift?.morePaths, "string", `${locale} projects.drift.morePaths`)
    assert.equal(typeof catalog.projects?.drift?.rescanNow, "string", `${locale} projects.drift.rescanNow`)
    for (const statusKey of ["missing_dir", "missing_manifest", "invalid_manifest", "changed_type", "inaccessible"]) {
      assert.equal(typeof catalog.projects?.drift?.statuses?.[statusKey], "string", `${locale} projects.drift.statuses.${statusKey}`)
    }
  }
})

test("W1.5 UI components wire drift resolution, banner actions, stale tab guards, and list verification", () => {
  const bannerSrc = readSource("components/features/project-detail/project-drift-banner.tsx")
  assert.equal(bannerSrc.includes("border-warning/40"), true)
  assert.equal(bannerSrc.includes("bg-warning-soft"), true)
  assert.equal(bannerSrc.includes("refreshBrowserProject"), true)
  assert.equal(bannerSrc.includes("startBrowserScan"), true)
  assert.equal(bannerSrc.includes('bumpMutationEpoch("scan")'), true)
  assert.equal(bannerSrc.includes("Date.parse"), true)
  assert.equal(bannerSrc.includes("ProjectErrorMessage"), true)

  const shellSrc = readSource("components/features/project-detail/project-page-shell.tsx")
  assert.equal(shellSrc.includes("resolveProjectDriftState"), true)
  assert.equal(shellSrc.includes("ProjectDriftBanner"), true)
  assert.equal(shellSrc.includes("lockDestructiveTabs"), true)

  const detailSrc = readSource("components/features/project-detail/project-detail-panel.tsx")
  assert.equal(detailSrc.includes("resolveProjectDriftState"), true)
  assert.equal(detailSrc.includes("ProjectDriftBanner"), true)
  assert.equal(detailSrc.includes("hideRunner"), true)

  const projectsPageSrc = readSource("app/projects/page.tsx")
  assert.equal(projectsPageSrc.includes("scanFinishedAt"), true)
  assert.equal(projectsPageSrc.includes("backHref"), true)

  const filesPageSrc = readSource("app/files/page.tsx")
  assert.equal(filesPageSrc.includes("isDriftErrorCode"), true)
  assert.equal(filesPageSrc.includes("ProjectDriftBanner"), true)

  const listSrc = readSource("components/features/project-list/project-list.tsx")
  assert.equal(listSrc.includes("verifyBrowserScan"), true)
  assert.equal(listSrc.includes("drift."), true)
})
