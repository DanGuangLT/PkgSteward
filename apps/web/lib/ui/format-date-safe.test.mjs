import { test } from "node:test"
import assert from "node:assert/strict"
import {
  formatDateWithPreference,
  safeFormatDateTime,
  safeFormatRelativeTime,
  safeParseDate,
} from "./format-date-safe.ts"

test("safeParseDate returns valid Date instances and null for invalid or empty inputs", () => {
  const valid = safeParseDate("2026-12-08T09:00:00.000Z")
  assert.ok(valid instanceof Date)
  assert.equal(valid.toISOString(), "2026-12-08T09:00:00.000Z")

  const fromTimestamp = safeParseDate(1_700_000_000_000)
  assert.ok(fromTimestamp instanceof Date)

  const fromDate = safeParseDate(new Date("2026-01-01T00:00:00.000Z"))
  assert.ok(fromDate instanceof Date)

  for (const invalid of [null, undefined, "", "   ", "not-a-date", Number.NaN, Number.POSITIVE_INFINITY, new Date("invalid")]) {
    assert.equal(safeParseDate(invalid), null, `expected null for ${String(invalid)}`)
  }
})

test("safeFormatDateTime formats valid dates and falls back cleanly on invalid dates or RangeError", () => {
  const stubFormat = {
    dateTime(value) {
      if (Number.isNaN(value.getTime()) || value.getUTCFullYear() > 9999) {
        throw new RangeError("Invalid time value")
      }
      return `FMT:${value.toISOString()}`
    },
  }

  assert.equal(
    safeFormatDateTime(stubFormat, "2026-12-08T09:00:00.000Z", { dateStyle: "medium" }),
    "FMT:2026-12-08T09:00:00.000Z",
  )

  assert.equal(safeFormatDateTime(stubFormat, "not-a-date"), "—")
  assert.equal(safeFormatDateTime(stubFormat, null, undefined, "fallback"), "fallback")
  assert.equal(safeFormatDateTime(stubFormat, undefined), "—")
  // Extreme timestamp that Date accepts or formatter rejects with RangeError
  assert.equal(safeFormatDateTime(stubFormat, "20260-01-01T00:00:00Z"), "—")
})

test("safeFormatRelativeTime formats valid dates and falls back cleanly on invalid inputs or RangeError", () => {
  const stubFormat = {
    relativeTime(date, now) {
      if (Number.isNaN(date.getTime()) || (now && Number.isNaN(now.getTime())) || date.getUTCFullYear() > 9999) {
        throw new RangeError("Invalid time value")
      }
      return `REL:${date.toISOString()}@${now ? now.toISOString() : "now"}`
    },
  }

  assert.equal(
    safeFormatRelativeTime(stubFormat, "2026-12-08T08:00:00.000Z", "2026-12-08T09:00:00.000Z"),
    "REL:2026-12-08T08:00:00.000Z@2026-12-08T09:00:00.000Z",
  )
  assert.equal(safeFormatRelativeTime(stubFormat, "not-a-date", "2026-12-08T09:00:00.000Z"), "—")
  assert.equal(safeFormatRelativeTime(stubFormat, "2026-12-08T08:00:00.000Z", "bad-now"), "—")
  assert.equal(safeFormatRelativeTime(stubFormat, null, undefined, "n/a"), "n/a")
  assert.equal(safeFormatRelativeTime(stubFormat, "20260-01-01T00:00:00Z", "2026-12-08T09:00:00.000Z"), "—")
})

test("formatDateWithPreference formats relative, absolute, and iso modes safely", () => {
  const stubFormat = {
    dateTime(value, options) {
      return `ABS:${value.toISOString()}:${options?.timeStyle ?? "none"}`
    },
    relativeTime(value, now) {
      return `REL:${value.toISOString()}@${now ? now.toISOString() : "none"}`
    },
  }

  assert.equal(
    formatDateWithPreference(stubFormat, "2026-12-08T08:00:00.123Z", {
      mode: "relative",
      now: "2026-12-08T09:00:00.000Z",
    }),
    "REL:2026-12-08T08:00:00.123Z@2026-12-08T09:00:00.000Z",
  )

  assert.equal(
    formatDateWithPreference(stubFormat, "2026-12-08T08:00:00.123Z", {
      mode: "absolute",
    }),
    "ABS:2026-12-08T08:00:00.123Z:short",
  )

  assert.equal(
    formatDateWithPreference(stubFormat, "2026-12-08T08:00:00.123Z", {
      mode: "absolute",
      dateOnly: true,
    }),
    "ABS:2026-12-08T08:00:00.123Z:none",
  )

  assert.equal(
    formatDateWithPreference(stubFormat, "2026-12-08T08:00:00.123Z", {
      mode: "iso",
    }),
    "2026-12-08T08:00:00Z",
  )

  assert.equal(
    formatDateWithPreference(stubFormat, "2026-12-08T08:00:00.123Z", {
      mode: "iso",
      dateOnly: true,
    }),
    "2026-12-08",
  )

  assert.equal(formatDateWithPreference(stubFormat, "bad", { mode: "iso" }), "—")
  assert.equal(formatDateWithPreference(stubFormat, null, { mode: "iso", fallback: "none" }), "none")
})
