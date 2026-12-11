import type { GlobalManager, GlobalOutdatedItem, GlobalPackage } from "@/lib/global-packages/global-types"

export type GlobalKpiFilterTarget = "all" | "manageable" | "guarded"

const MANAGED_FILTER: readonly GlobalPackage["status"][] = ["manageable"]
const GUARDED_FILTER: readonly GlobalPackage["status"][] = ["protected", "linked", "invalid"]

export function globalOutdatedItemKey(manager: GlobalManager, name: string): string {
  return `${manager}:${name}`
}

export function indexGlobalOutdatedItems(items: readonly GlobalOutdatedItem[]): ReadonlyMap<string, GlobalOutdatedItem> {
  const map = new Map<string, GlobalOutdatedItem>()
  for (const item of items) {
    map.set(globalOutdatedItemKey(item.manager, item.name), item)
  }
  return map
}

export function isGlobalKpiFilterActive(statuses: readonly GlobalPackage["status"][], target: GlobalKpiFilterTarget): boolean {
  if (target === "all") return statuses.length === 0
  if (target === "manageable") return statuses.length === 1 && statuses[0] === "manageable"
  return statuses.length === GUARDED_FILTER.length && GUARDED_FILTER.every(status => statuses.includes(status))
}

export function toggleGlobalKpiStatuses(
  statuses: readonly GlobalPackage["status"][],
  target: GlobalKpiFilterTarget,
): GlobalPackage["status"][] {
  if (target === "all") return []
  if (target === "manageable") {
    return isGlobalKpiFilterActive(statuses, "manageable") ? [] : [...MANAGED_FILTER]
  }
  return isGlobalKpiFilterActive(statuses, "guarded") ? [] : [...GUARDED_FILTER]
}
