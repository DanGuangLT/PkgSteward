"use client"

import { useId, useState } from "react"
import { DownloadIcon, EyeIcon } from "lucide-react"
import { useTranslations } from "next-intl"

import { GlobalActionLabel } from "@/components/features/global-packages/global-package-job"
import type { GlobalController } from "@/components/features/global-packages/global-packages-panel"
import { DisabledTooltip } from "@/components/shared/disabled-tooltip"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select"
import { globalActionPending } from "@/lib/global-packages/global-session"
import type { GlobalSelection } from "@/lib/global-packages/global-preview-form"
import { isValidGlobalPackageName, type GlobalManager, type GlobalManagerInventory } from "@/lib/global-packages/global-types"
import type { DisabledReasonKey } from "@/lib/ui/disabled-reasons"

export function GlobalPackageInstallCard({
  managers,
  activeManager,
  controller,
  blocked,
  onPreview,
}: {
  managers: readonly GlobalManagerInventory[]
  activeManager: GlobalManager
  controller: GlobalController
  blocked: boolean
  onPreview(selection: GlobalSelection, trigger: HTMLButtonElement): void
}) {
  const t = useTranslations("globalPackages")
  const tDisabled = useTranslations("disabledReasons")
  const id = useId()
  const [managerChoice, setManagerChoice] = useState<{ tabBase: GlobalManager; value: GlobalManager } | null>(null)
  const [packageName, setPackageName] = useState("")
  const [targetVersion, setTargetVersion] = useState("")

  const availableManagers = managers.filter(item => item.available)
  if (availableManagers.length === 0) return null

  const preferredManager =
    managerChoice && managerChoice.tabBase === activeManager
      ? managerChoice.value
      : activeManager
  const selectedInventory =
    availableManagers.find(item => item.manager === preferredManager) ?? availableManagers[0]
  const selectedManager = selectedInventory.manager
  const trimmedPkg = packageName.trim()
  const trimmedVersion = targetVersion.trim()
  const pkgValid = isValidGlobalPackageName(trimmedPkg)
  const existingPackage = trimmedPkg
    ? selectedInventory.packages.find(pkg => pkg.name === trimmedPkg) ?? null
    : null
  const alreadyInstalled = existingPackage !== null
  const versions =
    controller.state.versions?.manager === selectedManager &&
    controller.state.versions.package === trimmedPkg
      ? controller.state.versions
      : null
  const chosenOption =
    versions && (versions.versions.includes(trimmedVersion) || Object.hasOwn(versions.tags, trimmedVersion))
      ? trimmedVersion
      : ""

  const selection: GlobalSelection = {
    manager: selectedManager,
    package: trimmedPkg,
    action: "install",
    targetVersion: trimmedVersion,
  }
  const loadingVersions =
    trimmedPkg !== "" &&
    globalActionPending(controller.state, "versions", {
      manager: selectedManager,
      package: trimmedPkg,
    })
  const previewingInstall =
    trimmedPkg !== "" &&
    globalActionPending(controller.state, "preview", selection)

  let loadVersionsReasonKey: DisabledReasonKey | null = null
  if (blocked) loadVersionsReasonKey = "globalBusy"
  else if (!trimmedPkg) loadVersionsReasonKey = "enterPackageName"
  else if (!pkgValid) loadVersionsReasonKey = "invalidPackageName"

  let previewReasonKey: DisabledReasonKey | null = null
  if (blocked) previewReasonKey = "globalBusy"
  else if (!trimmedPkg) previewReasonKey = "enterPackageName"
  else if (!pkgValid) previewReasonKey = "invalidPackageName"
  else if (alreadyInstalled) previewReasonKey = "packageAlreadyInstalled"
  else if (!trimmedVersion) previewReasonKey = "chooseVersionFirst"

  const tagEntries = versions ? Object.entries(versions.tags) : []
  const versionEntries = versions ? versions.versions : []

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="min-w-0 space-y-4 rounded-md border border-border bg-card p-4 text-card-foreground md:p-6"
    >
      <div className="min-w-0 space-y-1">
        <h2 id={`${id}-title`} className="text-heading-lg text-foreground">
          {t("installCard.title")}
        </h2>
        <p className="text-caption text-muted-foreground [overflow-wrap:anywhere]">
          {t("installCard.description")}
        </p>
      </div>

      <div className="grid min-w-0 gap-4 md:grid-cols-2">
        <div className="min-w-0 space-y-2">
          <Label htmlFor={`${id}-manager`}>{t("manager")}</Label>
          <Select
            value={selectedManager}
            disabled={blocked}
            onValueChange={value => {
              if (value === "npm" || value === "pnpm" || value === "yarn") {
                setManagerChoice({ tabBase: activeManager, value })
              }
            }}
          >
            <SelectTrigger id={`${id}-manager`} className="min-h-10 w-full min-w-0 bg-background font-mono text-body-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" className="max-w-(--radix-select-trigger-width)">
              {availableManagers.map(item => (
                <SelectItem key={item.manager} value={item.manager}>
                  {item.manager}{item.version ? ` (${item.version})` : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="min-w-0 space-y-2">
          <Label htmlFor={`${id}-package`}>{t("installCard.packageLabel")}</Label>
          <Input
            id={`${id}-package`}
            value={packageName}
            placeholder={t("installCard.packagePlaceholder")}
            autoComplete="off"
            spellCheck={false}
            maxLength={214}
            disabled={blocked}
            className="min-w-0 font-mono"
            onChange={event => setPackageName(event.target.value)}
          />
        </div>
      </div>

      {alreadyInstalled && existingPackage ? (
        <p className="rounded-md border border-warning/40 bg-warning-soft px-3.5 py-2.5 text-caption font-medium text-warning [overflow-wrap:anywhere]">
          {t("installCard.alreadyInstalledHint", {
            name: existingPackage.name,
            version: existingPackage.version,
          })}
        </p>
      ) : null}

      {versions ? (
        <div className="min-w-0 space-y-2">
          <Label htmlFor={`${id}-versions`}>{t("availableVersions")}</Label>
          <Select
            value={chosenOption}
            disabled={blocked}
            onValueChange={value => setTargetVersion(value)}
          >
            <SelectTrigger id={`${id}-versions`} className="min-h-10 w-full min-w-0 bg-background font-mono text-body-sm">
              <SelectValue placeholder={t("chooseVersion")} />
            </SelectTrigger>
            <SelectContent position="popper" className="max-w-(--radix-select-trigger-width)">
              {tagEntries.length ? (
                <SelectGroup>
                  <SelectLabel>{t("tags")}</SelectLabel>
                  {tagEntries.map(([tag, version]) => (
                    <SelectItem key={tag} value={tag}>
                      {tag} → {version}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ) : null}
              {versionEntries.length ? (
                <SelectGroup>
                  <SelectLabel>{t("versions")}</SelectLabel>
                  {versionEntries.map(version => (
                    <SelectItem key={version} value={version}>
                      {version}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ) : null}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      <div className="min-w-0 space-y-2">
        <Label htmlFor={`${id}-version`}>{t("installCard.versionLabel")}</Label>
        <Input
          id={`${id}-version`}
          value={targetVersion}
          placeholder={t("installCard.versionPlaceholder")}
          autoComplete="off"
          spellCheck={false}
          maxLength={128}
          disabled={blocked}
          aria-describedby={`${id}-version-hint`}
          className="min-w-0 font-mono"
          onChange={event => setTargetVersion(event.target.value)}
        />
        <p id={`${id}-version-hint`} className="text-caption text-muted-foreground [overflow-wrap:anywhere]">
          {t("installCard.versionHint")}
        </p>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
        <DisabledTooltip reason={loadVersionsReasonKey ? tDisabled(loadVersionsReasonKey) : null}>
          <Button
            type="button"
            variant="secondary"
            disabled={loadVersionsReasonKey !== null}
            aria-busy={loadingVersions}
            className="h-auto min-h-10 max-w-full border-border whitespace-normal"
            onClick={() => {
              controller.select({
                manager: selectedManager,
                package: trimmedPkg,
                action: "install",
                targetVersion: trimmedVersion,
              })
              void controller.loadVersions({ manager: selectedManager, package: trimmedPkg })
            }}
          >
            <GlobalActionLabel pending={loadingVersions} icon={DownloadIcon}>
              {t(loadingVersions ? "loadingVersions" : "loadVersions")}
            </GlobalActionLabel>
          </Button>
        </DisabledTooltip>

        <DisabledTooltip reason={previewReasonKey ? tDisabled(previewReasonKey) : null}>
          <Button
            type="button"
            variant="secondary"
            disabled={previewReasonKey !== null}
            aria-busy={previewingInstall}
            className="h-auto min-h-10 max-w-full border-border whitespace-normal"
            onClick={event => onPreview(selection, event.currentTarget)}
          >
            <GlobalActionLabel pending={previewingInstall} icon={EyeIcon}>
              {t(previewingInstall ? "loadingPreview" : "installCard.previewAction")}
            </GlobalActionLabel>
          </Button>
        </DisabledTooltip>
      </div>
    </section>
  )
}
