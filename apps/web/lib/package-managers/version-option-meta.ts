import type {
  PmContext,
  PmManager,
  PmVersion,
  PmWritableManager,
} from "@/lib/package-managers/pm-types"

export interface ProjectVersionContext {
  pinnedVersion: string | null
  pinnedInCatalog: boolean
  pinnedOtherManager: { manager: PmManager; version: string } | null
  installedVersion: string | null
  installedInCatalog: boolean
}

export interface VersionOptionMeta {
  tags: readonly string[]
  isCurrentPin: boolean
  isInstalled: boolean
}

/** Collect all dist-tags for each version so multiple tags on one version do not overwrite each other. */
export function collectVersionTags(tags: Readonly<Record<string, string>>): Map<string, string[]> {
  const tagsByVersion = new Map<string, string[]>()
  for (const [tag, version] of Object.entries(tags)) {
    const existing = tagsByVersion.get(version)
    if (existing) existing.push(tag)
    else tagsByVersion.set(version, [tag])
  }
  return tagsByVersion
}

/** Summarize where the project's declared pin and installed tool stand relative to the loaded catalog rows. */
export function resolveProjectVersionContext(
  context: PmContext | null | undefined,
  manager: PmWritableManager,
  rows: readonly Pick<PmVersion, "version">[],
): ProjectVersionContext {
  const parsedPin = context?.parsedPin ?? null
  const pinnedVersion = parsedPin && parsedPin.manager === manager ? parsedPin.version : null
  const pinnedOtherManager =
    parsedPin && parsedPin.manager !== manager
      ? { manager: parsedPin.manager, version: parsedPin.version }
      : null
  const installedTool = context?.installed.find((tool) => tool.manager === manager)
  const installedVersion =
    installedTool?.status === "available" && installedTool.version ? installedTool.version : null

  return {
    pinnedVersion,
    pinnedInCatalog: pinnedVersion !== null && rows.some((row) => row.version === pinnedVersion),
    pinnedOtherManager,
    installedVersion,
    installedInCatalog:
      installedVersion !== null && rows.some((row) => row.version === installedVersion),
  }
}

/** Build display metadata for a single package manager version option. */
export function getVersionOptionMeta(
  version: string,
  tagsByVersion: ReadonlyMap<string, readonly string[]>,
  pinnedVersion: string | null,
  installedVersion: string | null,
): VersionOptionMeta {
  return {
    tags: tagsByVersion.get(version) ?? [],
    isCurrentPin: pinnedVersion !== null && version === pinnedVersion,
    isInstalled: installedVersion !== null && version === installedVersion,
  }
}
