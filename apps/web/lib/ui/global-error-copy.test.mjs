import { test } from "node:test"
import assert from "node:assert/strict"
import { resolveGlobalErrorCopy } from "./global-error-copy.ts"

test("resolveGlobalErrorCopy defaults to Vietnamese when cookie is missing or invalid", () => {
  for (const raw of [undefined, null, "", "THEME_PRESET=default", "NEXT_LOCALE=fr"]) {
    const copy = resolveGlobalErrorCopy(raw)
    assert.equal(copy.lang, "vi")
    assert.ok(copy.title.length > 0)
    assert.ok(copy.description.length > 0)
    assert.ok(copy.retryLabel.length > 0)
    assert.ok(copy.goHomeLabel.length > 0)
  }
})

test("resolveGlobalErrorCopy returns English copy when NEXT_LOCALE=en cookie is present", () => {
  const copy = resolveGlobalErrorCopy("THEME_PRESET=ocean; NEXT_LOCALE=en; OTHER=1")
  assert.equal(copy.lang, "en")
  assert.match(copy.retryLabel, /try again/i)
  assert.match(copy.goHomeLabel, /projects/i)
})

test("resolveGlobalErrorCopy handles whitespace around cookie pair", () => {
  const copy = resolveGlobalErrorCopy("  NEXT_LOCALE=en  ")
  assert.equal(copy.lang, "en")
})
