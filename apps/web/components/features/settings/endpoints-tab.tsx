"use client"

import { GlobeIcon, RotateCcwIcon, ShieldAlertIcon } from "lucide-react"
import { useState } from "react"
import { useTranslations } from "next-intl"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useNavigationLeaveGuard } from "@/hooks/use-navigation-leave-guard"
import {
  parseEndpointHostList,
  validateEndpointsDraftFields,
} from "@/lib/settings/settings-validation"
import type {
  ExternalEndpointsSettings,
  PrivilegedSettingsPatch,
  SettingsResetScope,
  SettingsSnapshot,
} from "@/lib/settings/types"

interface EndpointsDraftState {
  commitGeneration: number
  npmRegistryOrigin: string
  yarnRegistryOrigin: string
  npmWebHosts: string
  githubOrigin: string
  githubCodeloadOrigin: string
  advisoryAllowedHosts: string
}

function buildDraftFromSnapshot(
  ep: ExternalEndpointsSettings,
  commitGeneration: number
): EndpointsDraftState {
  return {
    commitGeneration,
    npmRegistryOrigin: ep.npmRegistryOrigin,
    yarnRegistryOrigin: ep.yarnRegistryOrigin,
    npmWebHosts: ep.npmWebHosts.join(", "),
    githubOrigin: ep.githubOrigin,
    githubCodeloadOrigin: ep.githubCodeloadOrigin,
    advisoryAllowedHosts: ep.advisoryAllowedHosts.join(", "),
  }
}

function hostListsEqual(raw: string, current: readonly string[]): boolean {
  const parsed = parseEndpointHostList(raw)
  return parsed.length === current.length && parsed.every((host, idx) => host === current[idx])
}

function canonicalOrigin(raw: string): string {
  return new URL(raw.trim()).origin
}

export function EndpointsTab({
  snapshot,
  commitGeneration = 0,
  busy,
  onPreviewUpdate,
  onPreviewReset,
}: {
  snapshot: SettingsSnapshot
  commitGeneration?: number
  busy: boolean
  onPreviewUpdate: (patch: PrivilegedSettingsPatch) => Promise<void>
  onPreviewReset: (scope: SettingsResetScope) => Promise<void>
}) {
  const t = useTranslations("settings.endpoints")
  const tSrc = useTranslations("settings.sources")
  const tVal = useTranslations("settings.validation")
  const ep = snapshot.document.endpoints
  const epSources = snapshot.sources.endpoints

  const [draft, setDraft] = useState<EndpointsDraftState | null>(null)
  const activeDraft: EndpointsDraftState =
    draft && draft.commitGeneration === commitGeneration
      ? draft
      : buildDraftFromSnapshot(ep, commitGeneration)

  const updateField = (field: keyof ExternalEndpointsSettings, value: string) => {
    setDraft((prev) => {
      const current =
        prev && prev.commitGeneration === commitGeneration
          ? prev
          : buildDraftFromSnapshot(ep, commitGeneration)
      return {
        ...current,
        [field]: value,
        commitGeneration,
      }
    })
  }

  const isDirty =
    draft !== null &&
    draft.commitGeneration === commitGeneration &&
    (activeDraft.npmRegistryOrigin.trim() !== ep.npmRegistryOrigin ||
      activeDraft.yarnRegistryOrigin.trim() !== ep.yarnRegistryOrigin ||
      !hostListsEqual(activeDraft.npmWebHosts, ep.npmWebHosts) ||
      activeDraft.githubOrigin.trim() !== ep.githubOrigin ||
      activeDraft.githubCodeloadOrigin.trim() !== ep.githubCodeloadOrigin ||
      !hostListsEqual(activeDraft.advisoryAllowedHosts, ep.advisoryAllowedHosts))

  useNavigationLeaveGuard(isDirty)

  const fieldErrors = validateEndpointsDraftFields({
    npmRegistryOrigin: activeDraft.npmRegistryOrigin,
    yarnRegistryOrigin: activeDraft.yarnRegistryOrigin,
    npmWebHosts: activeDraft.npmWebHosts,
    githubOrigin: activeDraft.githubOrigin,
    githubCodeloadOrigin: activeDraft.githubCodeloadOrigin,
    advisoryAllowedHosts: activeDraft.advisoryAllowedHosts,
  })
  const hasErrors = Object.keys(fieldErrors).length > 0

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy || !isDirty || hasErrors) return
    await onPreviewUpdate({
      endpoints: {
        npmRegistryOrigin: canonicalOrigin(activeDraft.npmRegistryOrigin),
        yarnRegistryOrigin: canonicalOrigin(activeDraft.yarnRegistryOrigin),
        npmWebHosts: parseEndpointHostList(activeDraft.npmWebHosts),
        githubOrigin: canonicalOrigin(activeDraft.githubOrigin),
        githubCodeloadOrigin: canonicalOrigin(activeDraft.githubCodeloadOrigin),
        advisoryAllowedHosts: parseEndpointHostList(activeDraft.advisoryAllowedHosts),
      },
    })
  }

  const renderField = ({
    id,
    field,
    label,
    hint,
    placeholder,
    multiline = false,
  }: {
    id: string
    field: keyof ExternalEndpointsSettings
    label: string
    hint: string
    placeholder: string
    multiline?: boolean
  }) => {
    const src = epSources[field]
    const err = fieldErrors[field]
    const hintId = `${id}-hint`
    const errId = `${id}-error`
    const describedBy = err ? `${hintId} ${errId}` : hintId

    return (
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <Label htmlFor={id} className="min-w-0 leading-snug">
            {label}
          </Label>
          <Badge variant={src === "settings" ? "default" : "secondary"}>{tSrc(src)}</Badge>
        </div>
        {multiline ? (
          <textarea
            id={id}
            rows={2}
            value={activeDraft[field]}
            onChange={(e) => updateField(field, e.target.value)}
            placeholder={placeholder}
            aria-invalid={err ? true : undefined}
            aria-describedby={describedBy}
            className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-body-sm text-foreground focus-ring-input aria-invalid:border-destructive"
          />
        ) : (
          <Input
            id={id}
            value={activeDraft[field]}
            onChange={(e) => updateField(field, e.target.value)}
            placeholder={placeholder}
            aria-invalid={err ? true : undefined}
            aria-describedby={describedBy}
            className="font-mono"
          />
        )}
        <p id={hintId} className="text-caption text-muted-foreground [overflow-wrap:anywhere]">
          {hint}
        </p>
        {err && (
          <p id={errId} role="alert" className="text-caption text-destructive">
            {tVal(err)}
          </p>
        )}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-start gap-2.5 rounded-md border border-warning/40 bg-warning-soft p-3.5 text-body-sm text-warning">
        <ShieldAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
        <div className="flex min-w-0 flex-col gap-1">
          <span className="font-semibold">{t("bannerTitle")}</span>
          <span className="[overflow-wrap:anywhere]">{t("bannerDescription")}</span>
        </div>
      </div>

      <form noValidate onSubmit={handleSubmit} className="flex flex-col gap-6">
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <GlobeIcon className="size-4 shrink-0 text-primary" aria-hidden />
              <CardTitle>{t("registriesTitle")}</CardTitle>
            </div>
            <CardDescription>{t("registriesDescription")}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-5">
            {renderField({
              id: "ep-npm-registry",
              field: "npmRegistryOrigin",
              label: t("npmRegistryOriginLabel"),
              hint: t("npmRegistryOriginHint"),
              placeholder: "https://registry.npmjs.org",
            })}
            {renderField({
              id: "ep-yarn-registry",
              field: "yarnRegistryOrigin",
              label: t("yarnRegistryOriginLabel"),
              hint: t("yarnRegistryOriginHint"),
              placeholder: "https://registry.yarnpkg.com",
            })}
            {renderField({
              id: "ep-npm-web-hosts",
              field: "npmWebHosts",
              label: t("npmWebHostsLabel"),
              hint: t("npmWebHostsHint"),
              placeholder: "npmjs.com, www.npmjs.com",
              multiline: true,
            })}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("sourcesTitle")}</CardTitle>
            <CardDescription>{t("sourcesDescription")}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-5">
            {renderField({
              id: "ep-github-origin",
              field: "githubOrigin",
              label: t("githubOriginLabel"),
              hint: t("githubOriginHint"),
              placeholder: "https://github.com",
            })}
            {renderField({
              id: "ep-github-codeload",
              field: "githubCodeloadOrigin",
              label: t("githubCodeloadOriginLabel"),
              hint: t("githubCodeloadOriginHint"),
              placeholder: "https://codeload.github.com",
            })}
            {renderField({
              id: "ep-advisory-hosts",
              field: "advisoryAllowedHosts",
              label: t("advisoryAllowedHostsLabel"),
              hint: t("advisoryAllowedHostsHint"),
              placeholder: "github.com, www.npmjs.com",
              multiline: true,
            })}
          </CardContent>
        </Card>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => void onPreviewReset("endpoints")}
          >
            <RotateCcwIcon className="size-4" aria-hidden />
            {t("resetEndpointsCta")}
          </Button>
          <Button type="submit" disabled={busy || !isDirty || hasErrors}>
            {t("previewSaveCta")}
          </Button>
        </div>
      </form>
    </div>
  )
}
