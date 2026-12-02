import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { ApiError } from "./response.ts"
import {
  DRIFT_ERROR_CODES,
  extractApiReason,
  isDriftErrorCode,
  shouldShowNpm12TrustNotice,
} from "./error-reason.ts"

const WEB_ROOT = new URL("../../", import.meta.url)
const readJson = (path) => JSON.parse(readFileSync(new URL(path, WEB_ROOT), "utf8"))
const readSource = (path) => readFileSync(new URL(path, WEB_ROOT), "utf8")

test("extractApiReason returns UNKNOWN with null reason for non-ApiError causes", () => {
  for (const cause of [null, undefined, "oops", 42, new Error("private"), { code: "NOT_FOUND", details: { reason: "PROJECT_DIR_MISSING" } }]) {
    assert.deepEqual(extractApiReason(cause), { code: "UNKNOWN", reason: null })
  }
})

test("extractApiReason promotes valid details.reason when code is missing or generic", () => {
  for (const genericCode of [undefined, "", "VALIDATION_ERROR", "NOT_FOUND", "FORBIDDEN", "CONFLICT", "HTTP_EXCEPTION"]) {
    const err = new ApiError(400, "TEST", genericCode, { reason: "PROJECT_DIR_MISSING" })
    assert.deepEqual(extractApiReason(err), {
      code: "PROJECT_DIR_MISSING",
      reason: "PROJECT_DIR_MISSING",
      statusCode: 400,
    })
  }
})

test("extractApiReason preserves specific non-generic code while still returning reason", () => {
  const err = new ApiError(409, "TEST", "TARGET_CHANGED", { reason: "MANIFEST_MISSING" })
  assert.deepEqual(extractApiReason(err), {
    code: "TARGET_CHANGED",
    reason: "MANIFEST_MISSING",
    statusCode: 409,
  })
})

test("extractApiReason validates reason format strictly (64 char max, UPPER_SNAKE_CASE)", () => {
  const maxLen = `A${"B0_".repeat(21)}` // 1 + 63 = 64 chars
  assert.equal(maxLen.length, 64)
  assert.deepEqual(
    extractApiReason(new ApiError(400, "TEST", "VALIDATION_ERROR", { reason: maxLen })),
    { code: maxLen, reason: maxLen, statusCode: 400 },
  )

  for (const badReason of [null, undefined, "", 123, "lowercase", "1_STARTS_WITH_DIGIT", "_LEADING_UNDERSCORE", "BAD-DASH", `${maxLen}X`, "A B"]) {
    assert.deepEqual(
      extractApiReason(new ApiError(403, "TEST", "FORBIDDEN", { reason: badReason })),
      { code: "FORBIDDEN", reason: null, statusCode: 403 },
    )
  }

  assert.deepEqual(
    extractApiReason(new ApiError(500, "TEST", undefined, { reason: "invalid" })),
    { code: "UNKNOWN", reason: null, statusCode: 500 },
  )
})

test("DRIFT_ERROR_CODES and isDriftErrorCode identify all filesystem drift codes", () => {
  assert.deepEqual(DRIFT_ERROR_CODES, [
    "PROJECT_DIR_MISSING",
    "MANIFEST_MISSING",
    "MANIFEST_INVALID_JSON",
    "MANIFEST_UNREADABLE",
    "PROJECT_SYMLINK_REPLACED",
    "PROJECT_NOT_SCANNED",
  ])
  for (const code of DRIFT_ERROR_CODES) {
    assert.equal(isDriftErrorCode(code), true)
  }
  for (const nonDrift of ["CONFIG_UNSUPPORTED", "UNKNOWN", "", null, undefined]) {
    assert.equal(isDriftErrorCode(nonDrift), false)
  }
})

test("shouldShowNpm12TrustNotice is true only when context manager is npm", () => {
  assert.equal(shouldShowNpm12TrustNotice({ manager: "npm" }), true)
  for (const ctx of [null, undefined, {}, { manager: null }, { manager: "pnpm" }, { manager: "yarn" }, { manager: "unknown" }, { manager: "ambiguous" }]) {
    assert.equal(shouldShowNpm12TrustNotice(ctx), false)
  }
})

test("W1.4 component wiring and i18n copy split between CONFIG_UNSUPPORTED, SHRINKWRAP_UNSUPPORTED_NPM12, and trust notices", () => {
  const en = readJson("messages/en.json")
  const vi = readJson("messages/vi.json")

  for (const [locale, catalog] of [["en", en], ["vi", vi]]) {
    // CONFIG_UNSUPPORTED must not carry npm 12 / shrinkwrap copy
    assert.equal(/npm\s*12|npm-shrinkwrap\.json/i.test(catalog.npmRunner.errors.CONFIG_UNSUPPORTED), false, `${locale} npmRunner.errors.CONFIG_UNSUPPORTED`)
    assert.equal(/npm\s*12|npm-shrinkwrap\.json/i.test(catalog.packageManagers.codes.CONFIG_UNSUPPORTED), false, `${locale} packageManagers.codes.CONFIG_UNSUPPORTED`)

    // SHRINKWRAP_UNSUPPORTED_NPM12 owns the npm 12 / shrinkwrap copy
    assert.equal(/npm\s*12/i.test(catalog.npmRunner.errors.SHRINKWRAP_UNSUPPORTED_NPM12), true, `${locale} npmRunner.errors.SHRINKWRAP_UNSUPPORTED_NPM12`)
    assert.equal(/npm-shrinkwrap\.json/i.test(catalog.npmRunner.errors.SHRINKWRAP_UNSUPPORTED_NPM12), true, `${locale} npmRunner.errors.SHRINKWRAP_UNSUPPORTED_NPM12`)
    assert.equal(/npm\s*12/i.test(catalog.packageManagers.codes.SHRINKWRAP_UNSUPPORTED_NPM12), true, `${locale} packageManagers.codes.SHRINKWRAP_UNSUPPORTED_NPM12`)
    assert.equal(/npm-shrinkwrap\.json/i.test(catalog.packageManagers.codes.SHRINKWRAP_UNSUPPORTED_NPM12), true, `${locale} packageManagers.codes.SHRINKWRAP_UNSUPPORTED_NPM12`)

    // npmRunner.trust split
    assert.equal(/npm\s*12|allowScripts/i.test(catalog.npmRunner.trust.projectCode), false, `${locale} npmRunner.trust.projectCode`)
    assert.equal(/npm\s*12/i.test(catalog.npmRunner.trust.npm12Scripts), true, `${locale} npmRunner.trust.npm12Scripts`)
    assert.equal(/allowScripts/i.test(catalog.npmRunner.trust.npm12Scripts), true, `${locale} npmRunner.trust.npm12Scripts`)

    // Required taxonomy keys across namespaces
    const sharedCodes = [
      "PROJECT_DIR_MISSING",
      "MANIFEST_MISSING",
      "MANIFEST_INVALID_JSON",
      "MANIFEST_UNREADABLE",
      "PROJECT_SYMLINK_REPLACED",
      "SHRINKWRAP_UNSUPPORTED_NPM12",
      "ANCESTOR_CONFIG_ERROR",
      "DEV_ENGINES_NOT_MANAGED",
      "DEV_ENGINES_UNSUPPORTED",
      "WORKSPACE_CONFIG_UNSUPPORTED",
    ]
    for (const code of sharedCodes) {
      assert.equal(typeof catalog.projectDetail.errors[code], "string", `${locale} projectDetail.errors.${code}`)
      assert.equal(typeof catalog.npmRunner.errors[code], "string", `${locale} npmRunner.errors.${code}`)
      assert.equal(typeof catalog.packageManagers.codes[code], "string", `${locale} packageManagers.codes.${code}`)
      assert.equal(typeof catalog.nodeRuntime.errors[code], "string", `${locale} nodeRuntime.errors.${code}`)
    }
    for (const key of ["manifestMissing", "manifestInvalid"]) {
      assert.equal(typeof catalog.nodeRuntime.projectCard[key], "string", `${locale} nodeRuntime.projectCard.${key}`)
    }
    for (const key of ["projectDirMissing", "manifestMissing", "manifestInvalidJson", "manifestUnreadable", "projectSymlinkReplaced"]) {
      assert.equal(typeof catalog.fileOps.errors[key], "string", `${locale} fileOps.errors.${key}`)
    }
  }

  const formSrc = readSource("components/features/npm-runner/npm-runner-form.tsx")
  assert.equal(formSrc.includes("shouldShowNpm12TrustNotice"), true)
  assert.equal(formSrc.includes("trust.npm12Scripts"), true)

  const cardSrc = readSource("components/features/node-runtime/project-node-runtime-card.tsx")
  assert.equal(cardSrc.includes("extractApiReason"), true)
  assert.equal(cardSrc.includes("manifestMissing"), true)
  assert.equal(cardSrc.includes("manifestInvalid"), true)
  assert.equal(cardSrc.includes("border-warning/40"), true)
  assert.equal(cardSrc.includes("bg-warning-soft"), true)
  assert.equal(cardSrc.includes("text-warning"), true)
})
