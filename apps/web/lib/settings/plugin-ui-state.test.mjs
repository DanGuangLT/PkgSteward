import { test } from "node:test"
import assert from "node:assert/strict"
import {
  resolveExtensionPointBadge,
  resolvePluginEntryDisabledReasonKey,
} from "./plugin-ui-state.ts"

test("resolveExtensionPointBadge maps schema-ready and planned statuses accurately", () => {
  assert.deepEqual(resolveExtensionPointBadge("schema-ready"), {
    labelKey: "schemaReady",
    variant: "secondary",
  })
  assert.deepEqual(resolveExtensionPointBadge("planned"), {
    labelKey: "plannedBadge",
    variant: "outline",
  })
})

test("resolvePluginEntryDisabledReasonKey prioritizes master switch before local plugin policy", () => {
  assert.equal(
    resolvePluginEntryDisabledReasonKey({ enabled: false, allowLocalPlugins: false }),
    "entryDisabledMasterOff",
  )
  assert.equal(
    resolvePluginEntryDisabledReasonKey({ enabled: false, allowLocalPlugins: true }),
    "entryDisabledMasterOff",
  )
  assert.equal(
    resolvePluginEntryDisabledReasonKey({ enabled: true, allowLocalPlugins: false }),
    "entryDisabledLocalOff",
  )
  assert.equal(
    resolvePluginEntryDisabledReasonKey({ enabled: true, allowLocalPlugins: true }),
    null,
  )
})
