import type { PluginExtensionPoint } from "@/lib/settings/types"

export interface ExtensionPointBadgeSpec {
  labelKey: "schemaReady" | "plannedBadge"
  variant: "secondary" | "outline"
}

export type PluginEntryDisabledReasonKey =
  | "entryDisabledMasterOff"
  | "entryDisabledLocalOff"

/** Maps backend extension-point readiness status to its displayed badge label key and variant. */
export function resolveExtensionPointBadge(
  status: PluginExtensionPoint["status"],
): ExtensionPointBadgeSpec {
  return status === "schema-ready"
    ? { labelKey: "schemaReady", variant: "secondary" }
    : { labelKey: "plannedBadge", variant: "outline" }
}

/** Returns an explanation i18n key when global/local plugin policy prevents toggling an individual plugin entry. */
export function resolvePluginEntryDisabledReasonKey(plugins: {
  enabled: boolean
  allowLocalPlugins: boolean
}): PluginEntryDisabledReasonKey | null {
  if (!plugins.enabled) return "entryDisabledMasterOff"
  if (!plugins.allowLocalPlugins) return "entryDisabledLocalOff"
  return null
}
