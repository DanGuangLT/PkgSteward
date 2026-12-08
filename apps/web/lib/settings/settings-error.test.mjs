import { test } from "node:test"
import assert from "node:assert/strict"
import { ApiError } from "../api/response.ts"
import {
  resolveSettingsErrorCodeKey,
  resolveSettingsErrorKey,
  SETTINGS_ERROR_CODE_KEYS,
} from "./settings-error.ts"

test("resolveSettingsErrorCodeKey and resolveSettingsErrorKey map known codes without exposing raw messages", () => {
  for (const code of SETTINGS_ERROR_CODE_KEYS) {
    const err = new ApiError(400, "Raw English error text", code)
    assert.equal(resolveSettingsErrorCodeKey(err), `errorCodes.${code}`)
    assert.equal(resolveSettingsErrorKey(err, "saveFailed"), `errorCodes.${code}`)
  }

  assert.equal(
    resolveSettingsErrorKey(
      new ApiError(409, "Preview expired on server", "CONFLICT", { reason: "PREVIEW_EXPIRED" }),
      "applyFailed",
    ),
    "errorCodes.PREVIEW_EXPIRED",
  )

  assert.equal(resolveSettingsErrorCodeKey(new ApiError(500, "Secret internal stack", "SOME_UNMAPPED_CODE")), null)
  assert.equal(
    resolveSettingsErrorKey(new ApiError(500, "Secret internal stack", "SOME_UNMAPPED_CODE"), "applyFailed"),
    "messages.applyFailed",
  )
  assert.equal(resolveSettingsErrorKey(new Error("Internal error text"), "previewFailed"), "messages.previewFailed")
  assert.equal(resolveSettingsErrorKey("weird error", "refreshFailed"), "messages.refreshFailed")
})
