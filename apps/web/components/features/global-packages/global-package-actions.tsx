"use client"

import { useId } from "react"
import { ArrowUpCircleIcon, DownloadIcon, EyeIcon, PencilIcon, Trash2Icon } from "lucide-react"
import { useTranslations } from "next-intl"
import { DisabledTooltip } from "@/components/shared/disabled-tooltip"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select"
import { GlobalActionLabel } from "@/components/features/global-packages/global-package-job"
import { globalActionPending } from "@/lib/global-packages/global-session"
import { globalActionDisabledReason } from "@/lib/ui/disabled-reasons"
import type { GlobalController } from "@/components/features/global-packages/global-packages-panel"
import type { GlobalSelection } from "@/lib/global-packages/global-preview-form"
import type { GlobalManager, GlobalPackage } from "@/lib/global-packages/global-types"

export function GlobalPackageActions({ manager, pkg, latestVersion = null, controller, blocked, onPreview }: {
  manager: GlobalManager
  pkg: GlobalPackage
  latestVersion?: string | null
  controller: GlobalController
  blocked: boolean
  onPreview(selection: GlobalSelection, trigger: HTMLButtonElement): void
}) {
  const t = useTranslations("globalPackages")
  const tDisabled = useTranslations("disabledReasons")
  const id = useId()
  const selection = controller.state.form.selection
  const editing = selection.manager === manager && selection.package === pkg.name && selection.action === "change"
  const versions = controller.state.versions
  const options = versions?.manager === manager && versions.package === pkg.name ? versions : null
  const change: GlobalSelection = { manager, package: pkg.name, action: "change", targetVersion: editing ? selection.targetVersion ?? "" : "" }
  const loadingVersions = globalActionPending(controller.state, "versions", change)
  const previewingChange = globalActionPending(controller.state, "preview", change)
  const previewingQuickUpdate = previewingChange && latestVersion !== null && selection.targetVersion === latestVersion
  const previewingRemove = globalActionPending(controller.state, "preview", { ...change, action: "remove" })
  const chosen = selection.targetVersion ?? ""
  const chosenOption = options && (options.versions.includes(chosen) || Object.hasOwn(options.tags, chosen)) ? chosen : ""
  const blockedReason = blocked ? tDisabled("globalBusy") : null
  const previewReasonKey = globalActionDisabledReason({
    blocked,
    needsVersion: true,
    hasVersion: Boolean(selection.targetVersion?.trim()),
  })
  const previewDisabledReason = previewReasonKey ? tDisabled(previewReasonKey) : null
  const tagEntries = options ? Object.entries(options.tags) : []
  const versionEntries = options ? options.versions : []

  return <div className="min-w-0 space-y-3">
    <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
      {latestVersion ? (
        <DisabledTooltip reason={blockedReason}>
          <Button
            type="button"
            variant="secondary"
            disabled={blocked}
            className="h-auto min-h-10 max-w-full border-border whitespace-normal"
            aria-busy={previewingQuickUpdate}
            aria-label={previewingQuickUpdate ? `${t("loadingPreview")} ${pkg.name}` : t("outdated.quickUpdateLabel", { name: pkg.name, version: latestVersion })}
            onClick={event => onPreview({ manager, package: pkg.name, action: "change", targetVersion: latestVersion }, event.currentTarget)}
          >
            <GlobalActionLabel pending={previewingQuickUpdate} icon={ArrowUpCircleIcon}>
              {t(previewingQuickUpdate ? "loadingPreview" : "outdated.quickUpdate", { version: latestVersion })}
            </GlobalActionLabel>
          </Button>
        </DisabledTooltip>
      ) : null}
      <DisabledTooltip reason={blockedReason}>
        <Button type="button" variant="secondary" disabled={blocked} className="h-auto min-h-10 max-w-full border-border whitespace-normal"
          aria-busy={previewingRemove} aria-label={previewingRemove ? `${t("loadingPreview")} ${pkg.name}` : t("removePackage", { name: pkg.name })}
          onClick={event => onPreview({ manager, package: pkg.name, action: "remove" }, event.currentTarget)}><GlobalActionLabel pending={previewingRemove} icon={Trash2Icon}>{t(previewingRemove ? "loadingPreview" : "remove")}</GlobalActionLabel></Button>
      </DisabledTooltip>
      <DisabledTooltip reason={blockedReason}>
        <Button type="button" variant="secondary" disabled={blocked} className="h-auto min-h-10 max-w-full border-border whitespace-normal"
          aria-busy={loadingVersions} aria-expanded={editing} aria-controls={`${id}-change`}
          aria-label={loadingVersions ? `${t("loadingVersions")} ${pkg.name}` : t("changePackage", { name: pkg.name })}
          onClick={() => {
            controller.select(editing ? { manager, package: "", action: "remove" } : change)
            if (!editing) void controller.loadVersions({ manager, package: pkg.name })
          }}><GlobalActionLabel pending={loadingVersions} icon={PencilIcon}>{t(loadingVersions ? "loadingVersions" : "change")}</GlobalActionLabel></Button>
      </DisabledTooltip>
    </div>
    {editing ? <div id={`${id}-change`} className="min-w-0 space-y-3 rounded-md border border-border bg-muted p-4 [overflow-wrap:anywhere]">
      <p role="status" aria-live="polite" aria-atomic="true" className="text-body-sm">{loadingVersions ? t("loadingVersions") : options ? t("versionsReady") : t("versionsHint")}</p>
      {options ? <div className="min-w-0 space-y-2">
        <Label htmlFor={`${id}-versions`}>{t("availableVersions")}</Label>
        <Select
          value={chosenOption}
          disabled={blocked}
          onValueChange={value => controller.select({ ...change, targetVersion: value })}
        >
          <SelectTrigger id={`${id}-versions`} className="min-h-10 w-full min-w-0 bg-background font-mono text-body-sm">
            <SelectValue placeholder={t("chooseVersion")} />
          </SelectTrigger>
          <SelectContent position="popper" className="max-w-(--radix-select-trigger-width)">
            {tagEntries.length ? (
              <SelectGroup>
                <SelectLabel>{t("tags")}</SelectLabel>
                {tagEntries.map(([tag, version]) => (
                  <SelectItem key={tag} value={tag} disabled={version === pkg.version}>
                    {tag} → {version === pkg.version ? t("currentVersion", { version }) : version}
                  </SelectItem>
                ))}
              </SelectGroup>
            ) : null}
            {versionEntries.length ? (
              <SelectGroup>
                <SelectLabel>{t("versions")}</SelectLabel>
                {versionEntries.map(version => (
                  <SelectItem key={version} value={version} disabled={version === pkg.version}>
                    {version === pkg.version ? t("currentVersion", { version }) : version}
                  </SelectItem>
                ))}
              </SelectGroup>
            ) : null}
          </SelectContent>
        </Select>
      </div> : null}
      <Label htmlFor={`${id}-target`}>{t("targetVersion")}</Label>
      <Input id={`${id}-target`} value={selection.targetVersion ?? ""} autoComplete="off" spellCheck={false}
        disabled={blocked} maxLength={256} className="min-w-0 font-mono" aria-describedby={`${id}-hint`}
        onChange={event => controller.select({ ...change, targetVersion: event.target.value })} />
      <p id={`${id}-hint`} className="text-body-sm text-muted-foreground">{t("versionHint")}</p>
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
        <DisabledTooltip reason={blockedReason}>
          <Button type="button" variant="secondary" disabled={blocked} className="h-auto min-h-10 max-w-full border-border whitespace-normal"
            aria-busy={loadingVersions} onClick={() => { void controller.loadVersions({ manager, package: pkg.name }) }}><GlobalActionLabel pending={loadingVersions} icon={DownloadIcon}>{t(loadingVersions ? "loadingVersions" : "loadVersions")}</GlobalActionLabel></Button>
        </DisabledTooltip>
        <DisabledTooltip reason={previewDisabledReason}>
          <Button type="button" variant="secondary" disabled={blocked || !selection.targetVersion?.trim()}
            aria-busy={previewingChange} className="h-auto min-h-10 max-w-full border-border whitespace-normal" onClick={event => onPreview(change, event.currentTarget)}><GlobalActionLabel pending={previewingChange} icon={EyeIcon}>{t(previewingChange ? "loadingPreview" : "preview")}</GlobalActionLabel></Button>
        </DisabledTooltip>
      </div>
    </div> : null}
  </div>
}
