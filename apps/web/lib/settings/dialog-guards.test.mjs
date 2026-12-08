import { test } from "node:test"
import assert from "node:assert/strict"
import {
  isPreviewExpired,
  shouldAcceptEscapeCancelPreview,
  shouldToggleSettingsModalShortcut,
} from "./dialog-guards.ts"

test("isPreviewExpired returns true only when expiresAt parses to a finite timestamp <= nowMs", () => {
  const now = Date.parse("2026-12-08T10:00:00.000Z")
  assert.equal(isPreviewExpired("2026-12-08T10:00:01.000Z", now), false)
  assert.equal(isPreviewExpired("2026-12-08T10:00:00.000Z", now), true)
  assert.equal(isPreviewExpired("2026-12-08T09:59:59.000Z", now), true)
  for (const bad of [null, undefined, "", "invalid-date"]) {
    assert.equal(isPreviewExpired(bad, now), false)
  }
})

test("shouldToggleSettingsModalShortcut allows clean Ctrl+, / Cmd+, and blocks unsafe states", () => {
  const base = {
    key: ",",
    ctrlKey: true,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    pathname: "/",
    hasOpenAlertDialog: false,
    isBusy: false,
  }
  assert.equal(shouldToggleSettingsModalShortcut(base), true)
  assert.equal(shouldToggleSettingsModalShortcut({ ...base, ctrlKey: false, metaKey: true }), true)

  assert.equal(shouldToggleSettingsModalShortcut({ ...base, key: "." }), false)
  assert.equal(shouldToggleSettingsModalShortcut({ ...base, ctrlKey: false }), false)
  assert.equal(shouldToggleSettingsModalShortcut({ ...base, altKey: true }), false)
  assert.equal(shouldToggleSettingsModalShortcut({ ...base, shiftKey: true }), false)
  assert.equal(shouldToggleSettingsModalShortcut({ ...base, repeat: true }), false)
  assert.equal(shouldToggleSettingsModalShortcut({ ...base, isComposing: true }), false)
  assert.equal(shouldToggleSettingsModalShortcut({ ...base, pathname: "/settings" }), false)
  assert.equal(shouldToggleSettingsModalShortcut({ ...base, hasOpenAlertDialog: true }), false)
  assert.equal(shouldToggleSettingsModalShortcut({ ...base, isBusy: true }), false)
})

test("shouldAcceptEscapeCancelPreview guards repeated, composing, and defaultPrevented events", () => {
  const valid = { key: "Escape", defaultPrevented: false, isComposing: false, repeat: false }
  assert.equal(shouldAcceptEscapeCancelPreview(valid), true)
  assert.equal(shouldAcceptEscapeCancelPreview({ ...valid, key: "Enter" }), false)
  assert.equal(shouldAcceptEscapeCancelPreview({ ...valid, defaultPrevented: true }), false)
  assert.equal(shouldAcceptEscapeCancelPreview({ ...valid, isComposing: true }), false)
  assert.equal(shouldAcceptEscapeCancelPreview({ ...valid, repeat: true }), false)
})
