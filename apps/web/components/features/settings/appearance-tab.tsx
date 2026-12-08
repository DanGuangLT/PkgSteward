"use client"

import {
  CheckIcon,
  DropletsIcon,
  EyeIcon,
  GlobeIcon,
  HardDriveIcon,
  ImageIcon,
  LayersIcon,
  MonitorIcon,
  MoonIcon,
  PanelLeftIcon,
  PanelTopIcon,
  RotateCcwIcon,
  SparklesIcon,
  SunIcon,
  TypeIcon,
  UploadIcon,
} from "lucide-react"
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { CSSProperties } from "react"
import { toast } from "sonner"
import { useTranslations } from "next-intl"

import { UnitNumberInput } from "@/components/features/settings/unit-number-input"
import { useSettings } from "@/components/settings/settings-provider"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  restoreBrowserDefaultPlugins,
  uploadBrowserWallpaperMedia,
} from "@/lib/api/settings/settings-browser"
import {
  BODY_FONTS,
  CONTENT_WIDTHS,
  DEFAULT_CUSTOM_TEXT_COLOR,
  DEFAULT_TEXT_READABILITY_PRESET,
  DENSITY_MODES,
  FONT_SCALES,
  LINE_HEIGHTS,
  MONO_FONTS,
  NAV_LAYOUTS,
  normalizeOptionalHexColor,
  RADIUS_MODES,
  REDUCED_MOTION_MODES,
  SURFACE_BLUR_BOUNDS,
  SURFACE_OPACITY_BOUNDS,
  SURFACE_SATURATION_BOUNDS,
  SURFACE_STYLE_PRESETS,
  SURFACE_STYLES,
  TEXT_COLOR_MODES,
  TEXT_EFFECT_SCOPES,
  TEXT_OUTLINE_WIDTH_BOUNDS,
  TEXT_READABILITY_MODES,
  TEXT_SHADOW_BLUR_BOUNDS,
  TEXT_SHADOW_OPACITY_BOUNDS,
  TEXT_SHADOW_PRESETS,
  TEXT_SHADOW_STRENGTHS,
  THEME_MODES,
  THEME_PRESET_IDS,
} from "@/lib/settings/appearance-prefs"
import type { ScheduleUpdateOptions } from "@/lib/settings/preferences-coordinator"
import { resolveSettingsErrorCodeKey } from "@/lib/settings/settings-error"
import {
  validateSurfaceGlassDraft,
  validateTextReadabilityDraft,
  resolveWallpaperImagePreviewUrl,
  validateUploadFileSize,
  validateWallpaperMediaUrl,
  validateWallpaperTuningDraft,
} from "@/lib/settings/settings-validation"
import {
  buildPluginAssetUrl,
  BUILTIN_WALLPAPER_ANIMATION_MODES,
  BUILTIN_WALLPAPER_MODES,
  type BuiltinWallpaperMode,
  DEFAULT_WALLPAPER_BLUR_PX,
  DEFAULT_WALLPAPER_PLUGIN_ID,
  inferMediaKindFromAsset,
  inferMediaKindFromUrl,
  normalizeWallpaperMediaUrl,
  resolveActiveWallpaper,
  resolveWallpaperMediaSource,
  type WallpaperMediaSource,
} from "@/lib/settings/wallpaper-presets"
import type {
  AppearanceSettings,
  PrimitiveConfigValue,
  SettingsContentWidth,
  SettingsDensity,
  SettingsFontFamily,
  SettingsFontScale,
  SettingsLineHeight,
  SettingsMonoFontFamily,
  SettingsNavigationLayout,
  SettingsRadius,
  SettingsReducedMotion,
  SettingsSurfaceStyle,
  SettingsTextColorMode,
  SettingsTextEffectScope,
  SettingsTextReadabilityMode,
  SettingsTextShadowStrength,
  SettingsThemeMode,
  SettingsThemePreset,
} from "@/lib/settings/types"
import { cn } from "@/lib/utils"

const CustomWallpaperMediaPanel = memo(function CustomWallpaperMediaPanel({
  wpConfig,
  activeMode,
  busy,
  onUploadLocalFile,
  onUseLocalMedia,
  onApplyMediaUrl,
}: {
  wpConfig: Record<string, PrimitiveConfigValue>
  activeMode: BuiltinWallpaperMode
  busy: boolean
  onUploadLocalFile: (file: File) => Promise<void>
  onUseLocalMedia: (assetPath: string) => void
  onApplyMediaUrl: (url: string) => void
}) {
  const t = useTranslations("settings.appearance")
  const tVal = useTranslations("settings.validation")
  const mediaInputRef = useRef<HTMLInputElement | null>(null)

  const activeSource = resolveWallpaperMediaSource(wpConfig)
  const savedUrl = typeof wpConfig.mediaUrl === "string" ? wpConfig.mediaUrl : ""
  const savedAsset = typeof wpConfig.mediaAsset === "string" ? wpConfig.mediaAsset : ""

  const [sourceTab, setSourceTab] = useState<WallpaperMediaSource>(activeSource)
  const [urlDraft, setUrlDraft] = useState(savedUrl)
  const [urlSubmitted, setUrlSubmitted] = useState(false)
  const [failedPreviewUrl, setFailedPreviewUrl] = useState<string | null>(null)

  const normalizedUrl = normalizeWallpaperMediaUrl(urlDraft)
  const rawUrlError =
    urlDraft.trim() !== "" || urlSubmitted
      ? validateWallpaperMediaUrl(urlDraft, { required: true })
      : null
  const previewImageUrl = resolveWallpaperImagePreviewUrl(urlDraft)

  const isCustomMediaActive = activeMode === "image" || activeMode === "video"
  const isLocalActive = isCustomMediaActive && activeSource === "local" && savedAsset !== ""
  const isUrlActive = isCustomMediaActive && activeSource === "url" && savedUrl !== ""
  const localAssetUrl = savedAsset ? buildPluginAssetUrl(DEFAULT_WALLPAPER_PLUGIN_ID, savedAsset) : null
  const isLocalVideo = savedAsset ? inferMediaKindFromAsset(savedAsset) === "video" : false

  return (
    <div className="flex flex-col gap-4 rounded-md border border-border bg-background p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <span className="text-body-sm font-semibold text-foreground">
            {t("wallpaperCustomSectionTitle")}
          </span>
          <span className="text-caption text-muted-foreground">
            {t("wallpaperCustomSectionDesc")}
          </span>
        </div>
        {isLocalActive && <Badge variant="success">{t("wallpaperLocalActiveBadge")}</Badge>}
        {isUrlActive && <Badge variant="success">{t("wallpaperUrlActiveBadge")}</Badge>}
      </div>

      <div className="flex flex-col gap-2">
        <Label>{t("wallpaperSourceLabel")}</Label>
        <ToggleGroup
          type="single"
          value={sourceTab}
          onValueChange={(val) => {
            if (val === "local" || val === "url") setSourceTab(val)
          }}
          aria-label={t("wallpaperSourceLabel")}
        >
          <ToggleGroupItem value="local">
            <HardDriveIcon className="size-4" aria-hidden />
            {t("wallpaperSourceLocal")}
          </ToggleGroupItem>
          <ToggleGroupItem value="url">
            <GlobeIcon className="size-4" aria-hidden />
            {t("wallpaperSourceUrl")}
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      {sourceTab === "local" ? (
        <div className="flex flex-col gap-3 rounded-md border border-border bg-card/40 p-3.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <input
              ref={mediaInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif,image/avif,video/mp4,video/webm"
              className="hidden"
              onChange={(e) => {
                const picked = e.target.files?.[0]
                if (picked) {
                  void onUploadLocalFile(picked)
                }
                e.target.value = ""
              }}
            />
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => mediaInputRef.current?.click()}
            >
              <UploadIcon className="size-4" aria-hidden />
              {t("uploadWallpaperMediaCta")}
            </Button>
            {savedAsset && (
              <Button
                type="button"
                size="sm"
                variant={isLocalActive ? "secondary" : "default"}
                disabled={busy || isLocalActive}
                onClick={() => onUseLocalMedia(savedAsset)}
              >
                <ImageIcon className="size-4" aria-hidden />
                {t("wallpaperUseLocalCta")}
              </Button>
            )}
          </div>

          {savedAsset && localAssetUrl ? (
            <div className="flex min-w-0 flex-wrap items-center gap-3">
              {!isLocalVideo && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={localAssetUrl}
                  alt=""
                  className="h-16 w-28 rounded-sm border border-border object-cover"
                />
              )}
              <span title={savedAsset} className="min-w-0 max-w-full truncate font-mono text-caption text-muted-foreground">
                {savedAsset}
              </span>
            </div>
          ) : (
            <p className="text-caption text-muted-foreground">{t("wallpaperNoLocalUploaded")}</p>
          )}
        </div>
      ) : (
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            setUrlSubmitted(true)
            const err = validateWallpaperMediaUrl(urlDraft, { required: true })
            if (err) return
            onApplyMediaUrl(normalizedUrl)
          }}
          className="flex flex-col gap-3 rounded-md border border-border bg-card/40 p-3.5"
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="wp-media-url">{t("wallpaperMediaUrlLabel")}</Label>
            <div className="flex flex-wrap gap-2">
              <Input
                id="wp-media-url"
                value={urlDraft}
                onChange={(e) => {
                  setUrlDraft(e.target.value)
                  if (urlSubmitted) setUrlSubmitted(false)
                  setFailedPreviewUrl(null)
                }}
                placeholder={t("wallpaperMediaUrlPlaceholder")}
                aria-invalid={rawUrlError ? true : undefined}
                className="w-full min-w-0 flex-1 font-mono sm:min-w-56"
              />
              <Button type="submit" disabled={busy || Boolean(rawUrlError)}>
                {t("wallpaperApplyUrlCta")}
              </Button>
            </div>
            <p className="text-caption text-muted-foreground">{t("wallpaperMediaUrlHint")}</p>
            {rawUrlError && (
              <p role="alert" className="text-caption text-destructive">
                {tVal(rawUrlError)}
              </p>
            )}
          </div>

          {previewImageUrl && (
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex flex-col gap-1">
                <span className="text-caption text-muted-foreground">
                  {t("wallpaperUrlPreviewLabel")}
                </span>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  key={previewImageUrl}
                  src={previewImageUrl}
                  alt=""
                  referrerPolicy="no-referrer"
                  onLoad={() => {
                    if (failedPreviewUrl) setFailedPreviewUrl(null)
                  }}
                  onError={() => setFailedPreviewUrl(previewImageUrl)}
                  className="h-20 w-36 rounded-sm border border-border bg-background object-cover"
                />
              </div>
              {failedPreviewUrl === previewImageUrl && (
                <p
                  role="alert"
                  className="flex-1 rounded-md border border-warning/40 bg-warning-soft p-2.5 text-caption text-warning"
                >
                  {t("wallpaperUrlLoadError")}
                </p>
              )}
            </div>
          )}
        </form>
      )}
    </div>
  )
})

type WallpaperTuningPayload = {
  blurPx: number
  dimOpacity: number
  surfaceOpacity: number
  speed: number
  pauseWhenHidden: boolean
}

const WallpaperTuningForm = memo(function WallpaperTuningForm({
  wpConfig,
  onSave,
  onFlush,
}: {
  wpConfig: Record<string, PrimitiveConfigValue>
  onSave: (tuning: WallpaperTuningPayload, options?: ScheduleUpdateOptions) => void
  onFlush: () => void
}) {
  const t = useTranslations("settings.appearance")
  const tVal = useTranslations("settings.validation")

  const savedBlur = parseIntInBounds(
    String(wpConfig.blurPx ?? DEFAULT_WALLPAPER_BLUR_PX),
    0,
    32,
    DEFAULT_WALLPAPER_BLUR_PX
  )
  const savedDim = parseIntInBounds(String(wpConfig.dimOpacity ?? 30), 0, 85, 30)
  const savedSurface = parseIntInBounds(String(wpConfig.surfaceOpacity ?? 86), 45, 100, 86)
  const savedSpeed = parseIntInBounds(String(wpConfig.speed ?? 100), 25, 250, 100)
  const savedPauseHidden = wpConfig.pauseWhenHidden !== false

  const [focusedField, setFocusedField] = useState<"blur" | "dim" | "surface" | "speed" | null>(null)
  const [blurDraft, setBlurDraft] = useState(String(savedBlur))
  const [dimDraft, setDimDraft] = useState(String(savedDim))
  const [surfaceDraft, setSurfaceDraft] = useState(String(savedSurface))
  const [speedDraft, setSpeedDraft] = useState(String(savedSpeed))

  const blurValue = focusedField === "blur" ? blurDraft : String(savedBlur)
  const dimValue = focusedField === "dim" ? dimDraft : String(savedDim)
  const surfaceValue = focusedField === "surface" ? surfaceDraft : String(savedSurface)
  const speedValue = focusedField === "speed" ? speedDraft : String(savedSpeed)

  const fieldErrors = validateWallpaperTuningDraft({
    blurPx: blurValue,
    dimOpacity: dimValue,
    surfaceOpacity: surfaceValue,
    speed: speedValue,
  })
  const hasErrors = Object.keys(fieldErrors).length > 0

  const buildCurrentTuning = (overrides: Partial<WallpaperTuningPayload> = {}): WallpaperTuningPayload => ({
    blurPx: parseIntInBounds(blurValue, 0, 32, savedBlur),
    dimOpacity: parseIntInBounds(dimValue, 0, 85, savedDim),
    surfaceOpacity: parseIntInBounds(surfaceValue, 45, 100, savedSurface),
    speed: parseIntInBounds(speedValue, 25, 250, savedSpeed),
    pauseWhenHidden: savedPauseHidden,
    ...overrides,
  })

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (hasErrors) return

    onSave({
      blurPx: Number(blurValue.trim()),
      dimOpacity: Number(dimValue.trim()),
      surfaceOpacity: Number(surfaceValue.trim()),
      speed: Number(speedValue.trim()),
      pauseWhenHidden: savedPauseHidden,
    })
    onFlush()
  }

  return (
    <form
      noValidate
      onSubmit={handleSubmit}
      className="flex flex-col gap-4 rounded-md border border-border bg-background p-4"
    >
      <span className="text-body-sm font-semibold text-foreground">{t("wallpaperTuningTitle")}</span>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="flex flex-col gap-1">
          <Label htmlFor="wp-blur">{t("wallpaperBlurLabel")}</Label>
          <UnitNumberInput
            id="wp-blur"
            type="number"
            min={0}
            max={32}
            step={1}
            unit="px"
            hint="0–32 px"
            value={blurValue}
            onFocus={() => {
              setBlurDraft(String(savedBlur))
              setFocusedField("blur")
            }}
            onChange={(e) => {
              const raw = e.target.value
              setBlurDraft(raw)
              const parsed = Number(raw.trim())
              if (Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= 32) {
                onSave(buildCurrentTuning({ blurPx: parsed }), { debounceMs: 250 })
              }
            }}
            onBlur={() => {
              setFocusedField(null)
              onFlush()
            }}
            error={fieldErrors.blurPx ? tVal(fieldErrors.blurPx) : null}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="wp-dim">{t("wallpaperDimLabel")}</Label>
          <UnitNumberInput
            id="wp-dim"
            type="number"
            min={0}
            max={85}
            step={1}
            unit="%"
            hint="0–85 %"
            value={dimValue}
            onFocus={() => {
              setDimDraft(String(savedDim))
              setFocusedField("dim")
            }}
            onChange={(e) => {
              const raw = e.target.value
              setDimDraft(raw)
              const parsed = Number(raw.trim())
              if (Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= 85) {
                onSave(buildCurrentTuning({ dimOpacity: parsed }), { debounceMs: 250 })
              }
            }}
            onBlur={() => {
              setFocusedField(null)
              onFlush()
            }}
            error={fieldErrors.dimOpacity ? tVal(fieldErrors.dimOpacity) : null}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="wp-surface">{t("wallpaperSurfaceOpacityLabel")}</Label>
          <UnitNumberInput
            id="wp-surface"
            type="number"
            min={45}
            max={100}
            step={1}
            unit="%"
            hint="45–100 %"
            value={surfaceValue}
            onFocus={() => {
              setSurfaceDraft(String(savedSurface))
              setFocusedField("surface")
            }}
            onChange={(e) => {
              const raw = e.target.value
              setSurfaceDraft(raw)
              const parsed = Number(raw.trim())
              if (Number.isSafeInteger(parsed) && parsed >= 45 && parsed <= 100) {
                onSave(buildCurrentTuning({ surfaceOpacity: parsed }), { debounceMs: 250 })
              }
            }}
            onBlur={() => {
              setFocusedField(null)
              onFlush()
            }}
            error={fieldErrors.surfaceOpacity ? tVal(fieldErrors.surfaceOpacity) : null}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="wp-speed">{t("wallpaperSpeedLabel")}</Label>
          <UnitNumberInput
            id="wp-speed"
            type="number"
            min={25}
            max={250}
            step={1}
            unit="%"
            hint="25–250 %"
            value={speedValue}
            onFocus={() => {
              setSpeedDraft(String(savedSpeed))
              setFocusedField("speed")
            }}
            onChange={(e) => {
              const raw = e.target.value
              setSpeedDraft(raw)
              const parsed = Number(raw.trim())
              if (Number.isSafeInteger(parsed) && parsed >= 25 && parsed <= 250) {
                onSave(buildCurrentTuning({ speed: parsed }), { debounceMs: 250 })
              }
            }}
            onBlur={() => {
              setFocusedField(null)
              onFlush()
            }}
            error={fieldErrors.speed ? tVal(fieldErrors.speed) : null}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex cursor-pointer items-center gap-2.5 text-body-sm select-none">
          <Checkbox
            checked={savedPauseHidden}
            onCheckedChange={(val) =>
              onSave(buildCurrentTuning({ pauseWhenHidden: val === true }))
            }
          />
          <span>{t("wallpaperPauseHiddenLabel")}</span>
        </label>
        <Button type="submit" size="sm" variant="secondary" disabled={hasErrors}>
          {t("wallpaperApplyTuningCta")}
        </Button>
      </div>
    </form>
  )
})

const RANGE_COMMIT_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
])

function isRangeCommitKey(key: string): boolean {
  return RANGE_COMMIT_KEYS.has(key)
}

function rangeProgressStyle(value: number, min: number, max: number): CSSProperties {
  const pct = max > min ? Math.round(((value - min) / (max - min)) * 100) : 0
  return { "--progress": `${Math.min(Math.max(pct, 0), 100)}%` } as CSSProperties
}

function parseIntInBounds(raw: string, min: number, max: number, fallback: number): number {
  const parsed = Number(raw.trim())
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) return fallback
  return parsed
}

const SurfaceMaterialCard = memo(function SurfaceMaterialCard({
  appearance,
  advancedMode,
  onPatchAppearance,
  onFlushPreferences,
}: {
  appearance: AppearanceSettings
  advancedMode: boolean
  onPatchAppearance: (patch: Partial<AppearanceSettings>, options?: ScheduleUpdateOptions) => void
  onFlushPreferences: () => void
}) {
  const t = useTranslations("settings.appearance")
  const tVal = useTranslations("settings.validation")

  const isSolid = appearance.surfaceStyle === "solid"
  const propSig = `${appearance.surfaceStyle}|${appearance.surfaceOpacity}|${appearance.surfaceBlurPx}|${appearance.surfaceSaturation}`
  const [focusedField, setFocusedField] = useState<"opacity" | "blur" | "saturation" | null>(null)
  const [opacityDraft, setOpacityDraft] = useState(String(appearance.surfaceOpacity))
  const [blurDraft, setBlurDraft] = useState(String(appearance.surfaceBlurPx))
  const [saturationDraft, setSaturationDraft] = useState(String(appearance.surfaceSaturation))
  const [dragState, setDragState] = useState<{
    sig: string
    opacity?: number
    blur?: number
    saturation?: number
  } | null>(null)

  const activeDrag = dragState && dragState.sig === propSig ? dragState : null
  const opacityInput =
    focusedField === "opacity"
      ? opacityDraft
      : String(activeDrag?.opacity ?? appearance.surfaceOpacity)
  const blurInput =
    focusedField === "blur" ? blurDraft : String(activeDrag?.blur ?? appearance.surfaceBlurPx)
  const saturationInput =
    focusedField === "saturation"
      ? saturationDraft
      : String(activeDrag?.saturation ?? appearance.surfaceSaturation)

  const opacityNum = parseIntInBounds(
    opacityInput,
    SURFACE_OPACITY_BOUNDS.min,
    SURFACE_OPACITY_BOUNDS.max,
    appearance.surfaceOpacity
  )
  const blurNum = parseIntInBounds(
    blurInput,
    SURFACE_BLUR_BOUNDS.min,
    SURFACE_BLUR_BOUNDS.max,
    appearance.surfaceBlurPx
  )
  const saturationNum = parseIntInBounds(
    saturationInput,
    SURFACE_SATURATION_BOUNDS.min,
    SURFACE_SATURATION_BOUNDS.max,
    appearance.surfaceSaturation
  )

  const glassErrors = validateSurfaceGlassDraft({
    surfaceOpacity: opacityInput,
    surfaceBlurPx: blurInput,
    surfaceSaturation: saturationInput,
  })
  const hasErrors = Object.keys(glassErrors).length > 0

  const renderPresetIcon = (style: SettingsSurfaceStyle) => {
    switch (style) {
      case "solid":
        return <LayersIcon className="size-4 shrink-0 text-primary" aria-hidden />
      case "frosted":
        return <SunIcon className="size-4 shrink-0 text-primary" aria-hidden />
      case "liquid-glass":
        return <DropletsIcon className="size-4 shrink-0 text-primary" aria-hidden />
      case "crystal":
        return <SparklesIcon className="size-4 shrink-0 text-primary" aria-hidden />
    }
  }

  const handleAdvancedSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (isSolid || hasErrors) return
    setDragState(null)
    onPatchAppearance({
      surfaceOpacity: Number(opacityInput.trim()),
      surfaceBlurPx: Number(blurInput.trim()),
      surfaceSaturation: Number(saturationInput.trim()),
      surfaceSpecularBorder: appearance.surfaceSpecularBorder,
    })
    onFlushPreferences()
  }

  const commitDrag = () => {
    setDragState(null)
    onFlushPreferences()
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <DropletsIcon className="size-5 text-primary" aria-hidden />
            <CardTitle>{t("surfaceSectionTitle")}</CardTitle>
          </div>
          <Badge variant={isSolid ? "secondary" : "success"}>
            {t(`surfaceStyles.${appearance.surfaceStyle}`)} · {opacityNum}%
          </Badge>
        </div>
        <CardDescription>{t("surfaceSectionDescription")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {SURFACE_STYLES.map((style) => {
            const preset = SURFACE_STYLE_PRESETS[style]
            const selected = appearance.surfaceStyle === style
            return (
              <button
                key={style}
                type="button"
                aria-pressed={selected}
                onClick={() => {
                  setFocusedField(null)
                  setDragState(null)
                  onPatchAppearance({
                    surfaceStyle: style,
                    ...preset,
                  })
                }}
                className={cn(
                  "flex flex-col justify-between gap-2 rounded-md border p-3.5 text-left transition-colors focus-ring",
                  selected
                    ? "border-primary bg-primary/5 ring-1 ring-primary"
                    : "border-border bg-background hover:bg-muted/50"
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {renderPresetIcon(style)}
                    <span className="text-body-sm font-semibold text-foreground">
                      {t(`surfaceStyles.${style}`)}
                    </span>
                  </div>
                  {selected && <CheckIcon className="size-4 shrink-0 text-primary" aria-hidden />}
                </div>
                <p className="text-caption text-muted-foreground">
                  {t(`surfaceStyleDescs.${style}`)}
                </p>
                <span className="font-mono text-caption text-muted-foreground">
                  {t("surfacePresetSummary", {
                    opacity: preset.surfaceOpacity,
                    blur: preset.surfaceBlurPx,
                  })}
                </span>
              </button>
            )
          })}
        </div>

        {isSolid ? (
          <p className="rounded-md border border-border bg-muted/40 p-3 text-caption text-muted-foreground">
            {t("surfaceSolidHint")}
          </p>
        ) : (
          <div className="flex flex-col gap-2 rounded-md border border-border bg-background p-4">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="surface-opacity-slider">{t("surfaceOpacityLabel")}</Label>
              <Badge variant="outline" className="font-mono tabular-nums">
                {opacityNum} %
              </Badge>
            </div>
            <input
              id="surface-opacity-slider"
              type="range"
              className="app-range-slider h-2 w-full rounded-full"
              style={rangeProgressStyle(
                opacityNum,
                SURFACE_OPACITY_BOUNDS.min,
                SURFACE_OPACITY_BOUNDS.max
              )}
              min={SURFACE_OPACITY_BOUNDS.min}
              max={SURFACE_OPACITY_BOUNDS.max}
              step={1}
              value={opacityNum}
              onChange={(e) => {
                const next = Number(e.target.value)
                setOpacityDraft(String(next))
                setDragState({ ...activeDrag, sig: propSig, opacity: next })
                onPatchAppearance({ surfaceOpacity: next }, { debounceMs: 300, deferReactState: true })
              }}
              onPointerUp={commitDrag}
              onTouchEnd={commitDrag}
              onKeyUp={(e) => {
                if (isRangeCommitKey(e.key)) {
                  commitDrag()
                }
              }}
              onBlur={commitDrag}
            />
            <div className="flex items-center justify-between text-caption text-muted-foreground">
              <span>{t("surfaceOpacityMinLabel")}</span>
              <span>{t("surfaceOpacityMaxLabel")}</span>
            </div>
          </div>
        )}

        {advancedMode && (
          <form
            noValidate
            onSubmit={handleAdvancedSubmit}
            className={cn(
              "flex flex-col gap-4 rounded-md border border-border bg-background p-4",
              isSolid && "opacity-60"
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-body-sm font-semibold text-foreground">
                {t("surfaceTuningTitle")}
              </span>
              {isSolid && (
                <span className="text-caption text-muted-foreground">
                  {t("surfaceSolidDisabledHint")}
                </span>
              )}
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="surface-opacity-num">{t("surfaceOpacityLabel")}</Label>
                <UnitNumberInput
                  id="surface-opacity-num"
                  type="number"
                  min={SURFACE_OPACITY_BOUNDS.min}
                  max={SURFACE_OPACITY_BOUNDS.max}
                  step={1}
                  unit="%"
                  hint="35–100 %"
                  disabled={isSolid}
                  value={opacityInput}
                  onFocus={() => {
                    setOpacityDraft(String(opacityNum))
                    setFocusedField("opacity")
                  }}
                  onChange={(e) => {
                    const raw = e.target.value
                    setOpacityDraft(raw)
                    const parsed = Number(raw.trim())
                    if (
                      Number.isSafeInteger(parsed) &&
                      parsed >= SURFACE_OPACITY_BOUNDS.min &&
                      parsed <= SURFACE_OPACITY_BOUNDS.max
                    ) {
                      onPatchAppearance(
                        { surfaceOpacity: parsed },
                        { debounceMs: 250, deferReactState: true }
                      )
                    }
                  }}
                  onBlur={() => {
                    setFocusedField(null)
                    commitDrag()
                  }}
                  error={glassErrors.surfaceOpacity ? tVal(glassErrors.surfaceOpacity) : null}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="surface-blur-num">{t("surfaceBlurLabel")}</Label>
                <UnitNumberInput
                  id="surface-blur-num"
                  type="number"
                  min={SURFACE_BLUR_BOUNDS.min}
                  max={SURFACE_BLUR_BOUNDS.max}
                  step={1}
                  unit="px"
                  hint="0–40 px"
                  disabled={isSolid}
                  value={blurInput}
                  onFocus={() => {
                    setBlurDraft(String(blurNum))
                    setFocusedField("blur")
                  }}
                  onChange={(e) => {
                    const raw = e.target.value
                    setBlurDraft(raw)
                    const parsed = Number(raw.trim())
                    if (
                      Number.isSafeInteger(parsed) &&
                      parsed >= SURFACE_BLUR_BOUNDS.min &&
                      parsed <= SURFACE_BLUR_BOUNDS.max
                    ) {
                      onPatchAppearance(
                        { surfaceBlurPx: parsed },
                        { debounceMs: 250, deferReactState: true }
                      )
                    }
                  }}
                  onBlur={() => {
                    setFocusedField(null)
                    commitDrag()
                  }}
                  error={glassErrors.surfaceBlurPx ? tVal(glassErrors.surfaceBlurPx) : null}
                />
                <input
                  type="range"
                  aria-label={t("surfaceBlurLabel")}
                  className="app-range-slider h-2 w-full rounded-full"
                  style={rangeProgressStyle(blurNum, SURFACE_BLUR_BOUNDS.min, SURFACE_BLUR_BOUNDS.max)}
                  min={SURFACE_BLUR_BOUNDS.min}
                  max={SURFACE_BLUR_BOUNDS.max}
                  step={1}
                  disabled={isSolid}
                  value={blurNum}
                  onChange={(e) => {
                    const next = Number(e.target.value)
                    setBlurDraft(String(next))
                    setDragState({ ...activeDrag, sig: propSig, blur: next })
                    onPatchAppearance(
                      { surfaceBlurPx: next },
                      { debounceMs: 300, deferReactState: true }
                    )
                  }}
                  onPointerUp={commitDrag}
                  onTouchEnd={commitDrag}
                  onKeyUp={(e) => {
                    if (isRangeCommitKey(e.key)) {
                      commitDrag()
                    }
                  }}
                  onBlur={commitDrag}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="surface-saturation-num">{t("surfaceSaturationLabel")}</Label>
                <UnitNumberInput
                  id="surface-saturation-num"
                  type="number"
                  min={SURFACE_SATURATION_BOUNDS.min}
                  max={SURFACE_SATURATION_BOUNDS.max}
                  step={5}
                  unit="%"
                  hint="100–220 %"
                  disabled={isSolid}
                  value={saturationInput}
                  onFocus={() => {
                    setSaturationDraft(String(saturationNum))
                    setFocusedField("saturation")
                  }}
                  onChange={(e) => {
                    const raw = e.target.value
                    setSaturationDraft(raw)
                    const parsed = Number(raw.trim())
                    if (
                      Number.isSafeInteger(parsed) &&
                      parsed >= SURFACE_SATURATION_BOUNDS.min &&
                      parsed <= SURFACE_SATURATION_BOUNDS.max
                    ) {
                      onPatchAppearance(
                        { surfaceSaturation: parsed },
                        { debounceMs: 250, deferReactState: true }
                      )
                    }
                  }}
                  onBlur={() => {
                    setFocusedField(null)
                    commitDrag()
                  }}
                  error={glassErrors.surfaceSaturation ? tVal(glassErrors.surfaceSaturation) : null}
                />
                <input
                  type="range"
                  aria-label={t("surfaceSaturationLabel")}
                  className="app-range-slider h-2 w-full rounded-full"
                  style={rangeProgressStyle(
                    saturationNum,
                    SURFACE_SATURATION_BOUNDS.min,
                    SURFACE_SATURATION_BOUNDS.max
                  )}
                  min={SURFACE_SATURATION_BOUNDS.min}
                  max={SURFACE_SATURATION_BOUNDS.max}
                  step={5}
                  disabled={isSolid}
                  value={saturationNum}
                  onChange={(e) => {
                    const next = Number(e.target.value)
                    setSaturationDraft(String(next))
                    setDragState({ ...activeDrag, sig: propSig, saturation: next })
                    onPatchAppearance(
                      { surfaceSaturation: next },
                      { debounceMs: 300, deferReactState: true }
                    )
                  }}
                  onPointerUp={commitDrag}
                  onTouchEnd={commitDrag}
                  onKeyUp={(e) => {
                    if (isRangeCommitKey(e.key)) {
                      commitDrag()
                    }
                  }}
                  onBlur={commitDrag}
                />
              </div>
            </div>

            <label
              className={cn(
                "flex items-center gap-3 rounded-md border border-border bg-card/40 p-3 select-none",
                isSolid ? "cursor-not-allowed" : "cursor-pointer"
              )}
            >
              <Checkbox
                disabled={isSolid}
                checked={appearance.surfaceSpecularBorder}
                onCheckedChange={(val) => {
                  if (isSolid) return
                  onPatchAppearance({ surfaceSpecularBorder: val === true })
                }}
              />
              <div className="flex flex-col gap-0.5">
                <span className="text-body-sm font-medium text-foreground">
                  {t("surfaceSpecularLabel")}
                </span>
                <span className="text-caption text-muted-foreground">
                  {t("surfaceSpecularDesc")}
                </span>
              </div>
            </label>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={isSolid}
                onClick={() => {
                  setFocusedField(null)
                  setDragState(null)
                  onPatchAppearance({ ...SURFACE_STYLE_PRESETS[appearance.surfaceStyle] })
                }}
              >
                <RotateCcwIcon className="size-4" aria-hidden />
                {t("surfaceResetPresetCta")}
              </Button>
              <Button type="submit" size="sm" variant="secondary" disabled={isSolid || hasErrors}>
                {t("surfaceApplyTuningCta")}
              </Button>
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  )
})

const CustomTextColorPicker = memo(function CustomTextColorPicker({
  savedCustomColor,
  textColorMode,
  needsDiscreteSync,
  onSelectColor,
  onFlushPreferences,
  onReportHexDraft,
}: {
  savedCustomColor: string | null
  textColorMode: SettingsTextColorMode
  needsDiscreteSync: boolean
  onSelectColor: (hex: string, options?: ScheduleUpdateOptions) => void
  onFlushPreferences: () => void
  onReportHexDraft: (rawHex: string, hasError: boolean) => void
}) {
  const t = useTranslations("settings.appearance")
  const tVal = useTranslations("settings.validation")

  const savedInput = savedCustomColor ?? DEFAULT_CUSTOM_TEXT_COLOR
  const propSig = `${textColorMode}|${savedCustomColor ?? ""}`

  const [focusedHex, setFocusedHex] = useState(false)
  const [hexDraft, setHexDraft] = useState(savedInput)
  const [liveDragHex, setLiveDragHex] = useState<{ sig: string; hex: string } | null>(null)

  const customColorInput = focusedHex
    ? hexDraft
    : liveDragHex && liveDragHex.sig === propSig
      ? liveDragHex.hex
      : savedInput

  const pickerHex = normalizeOptionalHexColor(customColorInput) ?? DEFAULT_CUSTOM_TEXT_COLOR
  const hexError = validateTextReadabilityDraft({
    textColorMode,
    textCustomColor: customColorInput,
    textShadowBlurPx: "0",
    textShadowOpacity: "0",
    textOutlineWidthPx: "0",
  }).textCustomColor

  const colorInputRef = useRef<HTMLInputElement | null>(null)
  const isDraggingColorRef = useRef(false)
  const colorRafRef = useRef<number | null>(null)
  const pendingColorRef = useRef<string | null>(null)
  const latestRef = useRef({ needsDiscreteSync, onSelectColor, onReportHexDraft, propSig })

  useEffect(() => {
    latestRef.current = { needsDiscreteSync, onSelectColor, onReportHexDraft, propSig }
  }, [needsDiscreteSync, onSelectColor, onReportHexDraft, propSig])

  useEffect(() => {
    const el = colorInputRef.current
    if (!el || isDraggingColorRef.current) return
    if (el.value.toLowerCase() !== pickerHex) {
      el.value = pickerHex
    }
  }, [pickerHex])

  useEffect(() => {
    const el = colorInputRef.current
    if (!el) return
    const handleNativeChange = () => {
      if (colorRafRef.current !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(colorRafRef.current)
        colorRafRef.current = null
      }
      pendingColorRef.current = null
      isDraggingColorRef.current = false
      const finalHex = el.value.toLowerCase()
      setLiveDragHex(null)
      setHexDraft(finalHex)
      latestRef.current.onReportHexDraft(finalHex, false)
      latestRef.current.onSelectColor(finalHex, { debounceMs: 0, deferReactState: false })
    }
    el.addEventListener("change", handleNativeChange)
    return () => {
      el.removeEventListener("change", handleNativeChange)
      if (colorRafRef.current !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(colorRafRef.current)
        colorRafRef.current = null
      }
      pendingColorRef.current = null
    }
  }, [])

  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor="text-custom-hex">{t("textCustomColorLabel")}</Label>
      <div className="flex flex-wrap items-center gap-2.5">
        <input
          ref={colorInputRef}
          type="color"
          aria-label={t("textCustomColorLabel")}
          defaultValue={pickerHex}
          onChange={(e) => {
            const nextHex = e.target.value.toLowerCase()
            isDraggingColorRef.current = true
            pendingColorRef.current = nextHex
            onSelectColor(nextHex, {
              debounceMs: 300,
              deferReactState: !needsDiscreteSync,
            })
            if (typeof window === "undefined") {
              setHexDraft(nextHex)
              setLiveDragHex({ sig: propSig, hex: nextHex })
              onReportHexDraft(nextHex, false)
              return
            }
            if (colorRafRef.current === null) {
              colorRafRef.current = window.requestAnimationFrame(() => {
                colorRafRef.current = null
                const latestHex = pendingColorRef.current
                pendingColorRef.current = null
                if (latestHex) {
                  setHexDraft(latestHex)
                  setLiveDragHex({
                    sig: latestRef.current.propSig,
                    hex: latestHex,
                  })
                  latestRef.current.onReportHexDraft(latestHex, false)
                }
              })
            }
          }}
          onBlur={() => {
            if (colorRafRef.current !== null && typeof window !== "undefined") {
              window.cancelAnimationFrame(colorRafRef.current)
              colorRafRef.current = null
            }
            const latestHex = pendingColorRef.current
            pendingColorRef.current = null
            isDraggingColorRef.current = false
            if (latestHex) {
              setHexDraft(latestHex)
              onReportHexDraft(latestHex, false)
            }
            setLiveDragHex(null)
            onFlushPreferences()
          }}
          className="h-10 w-14 cursor-pointer rounded-md border border-input bg-background p-1"
        />
        <Input
          id="text-custom-hex"
          value={customColorInput}
          onFocus={() => {
            setHexDraft(customColorInput)
            setFocusedHex(true)
          }}
          onChange={(e) => {
            const raw = e.target.value
            setHexDraft(raw)
            const normalized = normalizeOptionalHexColor(raw)
            const invalid = textColorMode === "custom" ? normalized === null : raw.trim() !== "" && normalized === null
            onReportHexDraft(raw, invalid)
            if (normalized) {
              setLiveDragHex({ sig: propSig, hex: normalized })
              onSelectColor(normalized, {
                debounceMs: 250,
                deferReactState: !needsDiscreteSync,
              })
            }
          }}
          onBlur={() => {
            setFocusedHex(false)
            setLiveDragHex(null)
            if (hexError) {
              onReportHexDraft(savedInput, false)
            }
            onFlushPreferences()
          }}
          placeholder={DEFAULT_CUSTOM_TEXT_COLOR}
          aria-invalid={hexError ? true : undefined}
          className="w-40 font-mono"
        />
      </div>
      <p className="text-caption text-muted-foreground">{t("textCustomColorHint")}</p>
      {hexError && (
        <p role="alert" className="text-caption text-destructive">
          {tVal(hexError)}
        </p>
      )}
    </div>
  )
})

const TextReadabilityCard = memo(function TextReadabilityCard({
  appearance,
  advancedMode,
  isWallpaperActive,
  onPatchAppearance,
  onFlushPreferences,
}: {
  appearance: AppearanceSettings
  advancedMode: boolean
  isWallpaperActive: boolean
  onPatchAppearance: (patch: Partial<AppearanceSettings>, options?: ScheduleUpdateOptions) => void
  onFlushPreferences: () => void
}) {
  const t = useTranslations("settings.appearance")
  const tVal = useTranslations("settings.validation")

  const isOff = appearance.textReadabilityMode === "off"
  const canDefer = appearance.textReadabilityMode === "custom"
  const propSig = `${appearance.textReadabilityMode}|${appearance.textShadowStrength}|${appearance.textShadowBlurPx}|${appearance.textShadowOpacity}|${appearance.textOutlineWidthPx}`

  const [focusedField, setFocusedField] = useState<"blur" | "opacity" | "outline" | null>(null)
  const [blurDraft, setBlurDraft] = useState(String(appearance.textShadowBlurPx))
  const [opacityDraft, setOpacityDraft] = useState(String(appearance.textShadowOpacity))
  const [outlineDraft, setOutlineDraft] = useState(String(appearance.textOutlineWidthPx))
  const [dragState, setDragState] = useState<{
    sig: string
    blur?: number
    opacity?: number
    outline?: number
  } | null>(null)
  const [hexInvalid, setHexInvalid] = useState(false)
  const latestHexRef = useRef(appearance.textCustomColor ?? DEFAULT_CUSTOM_TEXT_COLOR)

  useEffect(() => {
    latestHexRef.current = appearance.textCustomColor ?? DEFAULT_CUSTOM_TEXT_COLOR
  }, [appearance.textCustomColor])

  const activeDrag = dragState && dragState.sig === propSig ? dragState : null
  const blurInput =
    focusedField === "blur" ? blurDraft : String(activeDrag?.blur ?? appearance.textShadowBlurPx)
  const opacityInput =
    focusedField === "opacity"
      ? opacityDraft
      : String(activeDrag?.opacity ?? appearance.textShadowOpacity)
  const outlineInput =
    focusedField === "outline"
      ? outlineDraft
      : String(activeDrag?.outline ?? appearance.textOutlineWidthPx)

  const blurNum = parseIntInBounds(
    blurInput,
    TEXT_SHADOW_BLUR_BOUNDS.min,
    TEXT_SHADOW_BLUR_BOUNDS.max,
    appearance.textShadowBlurPx
  )
  const opacityNum = parseIntInBounds(
    opacityInput,
    TEXT_SHADOW_OPACITY_BOUNDS.min,
    TEXT_SHADOW_OPACITY_BOUNDS.max,
    appearance.textShadowOpacity
  )
  const outlineNum = parseIntInBounds(
    outlineInput,
    TEXT_OUTLINE_WIDTH_BOUNDS.min,
    TEXT_OUTLINE_WIDTH_BOUNDS.max,
    appearance.textOutlineWidthPx
  )

  const textErrors = validateTextReadabilityDraft({
    textColorMode: appearance.textColorMode,
    textCustomColor: appearance.textCustomColor ?? DEFAULT_CUSTOM_TEXT_COLOR,
    textShadowBlurPx: blurInput,
    textShadowOpacity: opacityInput,
    textOutlineWidthPx: outlineInput,
  })
  const hasErrors =
    hexInvalid ||
    Boolean(textErrors.textShadowBlurPx || textErrors.textShadowOpacity || textErrors.textOutlineWidthPx)

  const needsCustomColorScopeUpgrade =
    !isWallpaperActive && appearance.textEffectScope === "wallpaper-only"
  const needsDiscreteSync =
    appearance.textReadabilityMode !== "custom" ||
    appearance.textColorMode !== "custom" ||
    needsCustomColorScopeUpgrade

  const handleSelectCustomColor = useCallback(
    (nextHex: string, options?: ScheduleUpdateOptions) => {
      latestHexRef.current = nextHex
      onPatchAppearance(
        {
          textReadabilityMode: "custom",
          textColorMode: "custom",
          textCustomColor: nextHex,
          ...(needsCustomColorScopeUpgrade ? { textEffectScope: "always" } : {}),
        },
        options
      )
    },
    [needsCustomColorScopeUpgrade, onPatchAppearance]
  )

  const handleReportHexDraft = useCallback((rawHex: string, invalid: boolean) => {
    latestHexRef.current = rawHex
    setHexInvalid(invalid)
  }, [])

  const scopePatchForColorMode = (
    nextColorMode: SettingsTextColorMode
  ): Partial<AppearanceSettings> =>
    !isWallpaperActive &&
    appearance.textEffectScope === "wallpaper-only" &&
    (nextColorMode === "light" || nextColorMode === "dark" || nextColorMode === "custom")
      ? { textEffectScope: "always" }
      : {}

  const visibleColorModes: readonly SettingsTextColorMode[] = advancedMode
    ? TEXT_COLOR_MODES
    : TEXT_COLOR_MODES.filter((mode) => mode !== "custom")

  const handleModeSelect = (mode: SettingsTextReadabilityMode) => {
    setFocusedField(null)
    setDragState(null)
    if (mode === "auto") {
      setHexInvalid(false)
      onPatchAppearance({ ...DEFAULT_TEXT_READABILITY_PRESET })
      return
    }
    if (mode === "off") {
      onPatchAppearance({ textReadabilityMode: "off" })
      return
    }
    onPatchAppearance({ textReadabilityMode: "custom" })
  }

  const handleAdvancedSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (isOff || hasErrors) return
    setDragState(null)
    const rawHex = latestHexRef.current
    const normalizedColor =
      appearance.textColorMode === "custom"
        ? (normalizeOptionalHexColor(rawHex) ?? DEFAULT_CUSTOM_TEXT_COLOR)
        : normalizeOptionalHexColor(rawHex)
    onPatchAppearance({
      textReadabilityMode: "custom",
      textColorMode: appearance.textColorMode,
      textCustomColor: normalizedColor,
      textShadowBlurPx: Number(blurInput.trim()),
      textShadowOpacity: Number(opacityInput.trim()),
      textOutlineWidthPx: Number(outlineInput.trim()),
      textEffectScope: appearance.textEffectScope,
    })
    onFlushPreferences()
  }

  const commitDrag = () => {
    setDragState(null)
    onFlushPreferences()
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <TypeIcon className="size-5 text-primary" aria-hidden />
            <CardTitle>{t("textSectionTitle")}</CardTitle>
          </div>
          <Badge
            variant={
              appearance.textReadabilityMode === "auto"
                ? "success"
                : appearance.textReadabilityMode === "off"
                  ? "secondary"
                  : "outline"
            }
          >
            {t(`textModes.${appearance.textReadabilityMode}`)}
          </Badge>
        </div>
        <CardDescription>{t("textSectionDescription")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <div className="grid gap-3 sm:grid-cols-3">
          {TEXT_READABILITY_MODES.map((mode) => {
            const selected = appearance.textReadabilityMode === mode
            return (
              <button
                key={mode}
                type="button"
                aria-pressed={selected}
                onClick={() => handleModeSelect(mode)}
                className={cn(
                  "flex flex-col justify-between gap-2 rounded-md border p-3.5 text-left transition-colors focus-ring",
                  selected
                    ? "border-primary bg-primary/5 ring-1 ring-primary"
                    : "border-border bg-background hover:bg-muted/50"
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <EyeIcon className="size-4 shrink-0 text-primary" aria-hidden />
                    <span className="text-body-sm font-semibold text-foreground">
                      {t(`textModes.${mode}`)}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {mode === "auto" && (
                      <Badge variant="success">{t("recommendedBadge")}</Badge>
                    )}
                    {selected && <CheckIcon className="size-4 shrink-0 text-primary" aria-hidden />}
                  </div>
                </div>
                <p className="text-caption text-muted-foreground">{t(`textModeDescs.${mode}`)}</p>
              </button>
            )
          })}
        </div>

        {!isOff && (
          <>
            <div className="flex flex-col gap-4 rounded-md border border-border bg-background p-4">
              <div className="flex flex-col gap-2">
                <Label>{t("textShadowLabel")}</Label>
                <ToggleGroup
                  type="single"
                  value={appearance.textShadowStrength}
                  onValueChange={(val) => {
                    if (
                      val &&
                      TEXT_SHADOW_STRENGTHS.includes(val as SettingsTextShadowStrength)
                    ) {
                      setDragState(null)
                      const nextShadow = val as SettingsTextShadowStrength
                      const preset = TEXT_SHADOW_PRESETS[nextShadow]
                      onPatchAppearance({
                        textReadabilityMode:
                          nextShadow === "auto" && appearance.textColorMode === "theme"
                            ? "auto"
                            : "custom",
                        textShadowStrength: nextShadow,
                        ...preset,
                      })
                    }
                  }}
                >
                  {TEXT_SHADOW_STRENGTHS.map((strength) => (
                    <ToggleGroupItem key={strength} value={strength}>
                      {t(`textShadows.${strength}`)}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>

              <div className="flex flex-col gap-2">
                <Label>{t("textColorModeLabel")}</Label>
                <ToggleGroup
                  type="single"
                  value={appearance.textColorMode}
                  onValueChange={(val) => {
                    if (val && TEXT_COLOR_MODES.includes(val as SettingsTextColorMode)) {
                      const nextColorMode = val as SettingsTextColorMode
                      const nextCustomHex =
                        nextColorMode === "custom"
                          ? (normalizeOptionalHexColor(latestHexRef.current) ??
                            DEFAULT_CUSTOM_TEXT_COLOR)
                          : undefined
                      setHexInvalid(false)
                      onPatchAppearance({
                        textReadabilityMode:
                          nextColorMode === "theme" && appearance.textShadowStrength === "auto"
                            ? "auto"
                            : "custom",
                        textColorMode: nextColorMode,
                        ...(nextCustomHex !== undefined ? { textCustomColor: nextCustomHex } : {}),
                        ...scopePatchForColorMode(nextColorMode),
                      })
                    }
                  }}
                >
                  {visibleColorModes.map((mode) => (
                    <ToggleGroupItem key={mode} value={mode}>
                      {t(`textColorModes.${mode}`)}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>

              <label className="flex cursor-pointer items-center gap-3 rounded-md border border-border bg-card/40 p-3 select-none">
                <Checkbox
                  checked={appearance.textBoostMuted}
                  onCheckedChange={(val) => onPatchAppearance({ textBoostMuted: val === true })}
                />
                <div className="flex flex-col gap-0.5">
                  <span className="text-body-sm font-medium text-foreground">
                    {t("textBoostMutedLabel")}
                  </span>
                  <span className="text-caption text-muted-foreground">
                    {t("textBoostMutedDesc")}
                  </span>
                </div>
              </label>
            </div>

            {advancedMode && (
              <form
                noValidate
                onSubmit={handleAdvancedSubmit}
                className="flex flex-col gap-4 rounded-md border border-border bg-background p-4"
              >
                <CustomTextColorPicker
                  savedCustomColor={appearance.textCustomColor}
                  textColorMode={appearance.textColorMode}
                  needsDiscreteSync={needsDiscreteSync}
                  onSelectColor={handleSelectCustomColor}
                  onFlushPreferences={onFlushPreferences}
                  onReportHexDraft={handleReportHexDraft}
                />

                <div className="grid gap-4 sm:grid-cols-3">
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="text-shadow-blur-num">{t("textShadowBlurLabel")}</Label>
                    <UnitNumberInput
                      id="text-shadow-blur-num"
                      type="number"
                      min={TEXT_SHADOW_BLUR_BOUNDS.min}
                      max={TEXT_SHADOW_BLUR_BOUNDS.max}
                      step={1}
                      unit="px"
                      hint="0–24 px"
                      value={blurInput}
                      onFocus={() => {
                        setBlurDraft(String(blurNum))
                        setFocusedField("blur")
                      }}
                      onChange={(e) => {
                        const raw = e.target.value
                        setBlurDraft(raw)
                        const parsed = Number(raw.trim())
                        if (
                          Number.isSafeInteger(parsed) &&
                          parsed >= TEXT_SHADOW_BLUR_BOUNDS.min &&
                          parsed <= TEXT_SHADOW_BLUR_BOUNDS.max
                        ) {
                          onPatchAppearance(
                            {
                              textReadabilityMode: "custom",
                              textShadowBlurPx: parsed,
                            },
                            { debounceMs: 250, deferReactState: canDefer }
                          )
                        }
                      }}
                      onBlur={() => {
                        setFocusedField(null)
                        commitDrag()
                      }}
                      error={textErrors.textShadowBlurPx ? tVal(textErrors.textShadowBlurPx) : null}
                    />
                    <input
                      type="range"
                      aria-label={t("textShadowBlurLabel")}
                      className="app-range-slider h-2 w-full rounded-full"
                      style={rangeProgressStyle(
                        blurNum,
                        TEXT_SHADOW_BLUR_BOUNDS.min,
                        TEXT_SHADOW_BLUR_BOUNDS.max
                      )}
                      min={TEXT_SHADOW_BLUR_BOUNDS.min}
                      max={TEXT_SHADOW_BLUR_BOUNDS.max}
                      step={1}
                      value={blurNum}
                      onChange={(e) => {
                        const next = Number(e.target.value)
                        setBlurDraft(String(next))
                        setDragState({ ...activeDrag, sig: propSig, blur: next })
                        onPatchAppearance(
                          {
                            textReadabilityMode: "custom",
                            textShadowBlurPx: next,
                          },
                          { debounceMs: 300, deferReactState: canDefer }
                        )
                      }}
                      onPointerUp={commitDrag}
                      onTouchEnd={commitDrag}
                      onKeyUp={(e) => {
                        if (isRangeCommitKey(e.key)) {
                          commitDrag()
                        }
                      }}
                      onBlur={commitDrag}
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="text-shadow-opacity-num">{t("textShadowOpacityLabel")}</Label>
                    <UnitNumberInput
                      id="text-shadow-opacity-num"
                      type="number"
                      min={TEXT_SHADOW_OPACITY_BOUNDS.min}
                      max={TEXT_SHADOW_OPACITY_BOUNDS.max}
                      step={1}
                      unit="%"
                      hint="0–100 %"
                      value={opacityInput}
                      onFocus={() => {
                        setOpacityDraft(String(opacityNum))
                        setFocusedField("opacity")
                      }}
                      onChange={(e) => {
                        const raw = e.target.value
                        setOpacityDraft(raw)
                        const parsed = Number(raw.trim())
                        if (
                          Number.isSafeInteger(parsed) &&
                          parsed >= TEXT_SHADOW_OPACITY_BOUNDS.min &&
                          parsed <= TEXT_SHADOW_OPACITY_BOUNDS.max
                        ) {
                          onPatchAppearance(
                            {
                              textReadabilityMode: "custom",
                              textShadowOpacity: parsed,
                            },
                            { debounceMs: 250, deferReactState: canDefer }
                          )
                        }
                      }}
                      onBlur={() => {
                        setFocusedField(null)
                        commitDrag()
                      }}
                      error={
                        textErrors.textShadowOpacity ? tVal(textErrors.textShadowOpacity) : null
                      }
                    />
                    <input
                      type="range"
                      aria-label={t("textShadowOpacityLabel")}
                      className="app-range-slider h-2 w-full rounded-full"
                      style={rangeProgressStyle(
                        opacityNum,
                        TEXT_SHADOW_OPACITY_BOUNDS.min,
                        TEXT_SHADOW_OPACITY_BOUNDS.max
                      )}
                      min={TEXT_SHADOW_OPACITY_BOUNDS.min}
                      max={TEXT_SHADOW_OPACITY_BOUNDS.max}
                      step={1}
                      value={opacityNum}
                      onChange={(e) => {
                        const next = Number(e.target.value)
                        setOpacityDraft(String(next))
                        setDragState({ ...activeDrag, sig: propSig, opacity: next })
                        onPatchAppearance(
                          {
                            textReadabilityMode: "custom",
                            textShadowOpacity: next,
                          },
                          { debounceMs: 300, deferReactState: canDefer }
                        )
                      }}
                      onPointerUp={commitDrag}
                      onTouchEnd={commitDrag}
                      onKeyUp={(e) => {
                        if (isRangeCommitKey(e.key)) {
                          commitDrag()
                        }
                      }}
                      onBlur={commitDrag}
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="text-outline-num">{t("textOutlineWidthLabel")}</Label>
                    <UnitNumberInput
                      id="text-outline-num"
                      type="number"
                      min={TEXT_OUTLINE_WIDTH_BOUNDS.min}
                      max={TEXT_OUTLINE_WIDTH_BOUNDS.max}
                      step={1}
                      unit="px"
                      hint="0–3 px"
                      value={outlineInput}
                      onFocus={() => {
                        setOutlineDraft(String(outlineNum))
                        setFocusedField("outline")
                      }}
                      onChange={(e) => {
                        const raw = e.target.value
                        setOutlineDraft(raw)
                        const parsed = Number(raw.trim())
                        if (
                          Number.isSafeInteger(parsed) &&
                          parsed >= TEXT_OUTLINE_WIDTH_BOUNDS.min &&
                          parsed <= TEXT_OUTLINE_WIDTH_BOUNDS.max
                        ) {
                          onPatchAppearance(
                            {
                              textReadabilityMode: "custom",
                              textOutlineWidthPx: parsed,
                            },
                            { debounceMs: 250, deferReactState: canDefer }
                          )
                        }
                      }}
                      onBlur={() => {
                        setFocusedField(null)
                        commitDrag()
                      }}
                      error={
                        textErrors.textOutlineWidthPx ? tVal(textErrors.textOutlineWidthPx) : null
                      }
                    />
                    <input
                      type="range"
                      aria-label={t("textOutlineWidthLabel")}
                      className="app-range-slider h-2 w-full rounded-full"
                      style={rangeProgressStyle(
                        outlineNum,
                        TEXT_OUTLINE_WIDTH_BOUNDS.min,
                        TEXT_OUTLINE_WIDTH_BOUNDS.max
                      )}
                      min={TEXT_OUTLINE_WIDTH_BOUNDS.min}
                      max={TEXT_OUTLINE_WIDTH_BOUNDS.max}
                      step={1}
                      value={outlineNum}
                      onChange={(e) => {
                        const next = Number(e.target.value)
                        setOutlineDraft(String(next))
                        setDragState({ ...activeDrag, sig: propSig, outline: next })
                        onPatchAppearance(
                          {
                            textReadabilityMode: "custom",
                            textOutlineWidthPx: next,
                          },
                          { debounceMs: 300, deferReactState: canDefer }
                        )
                      }}
                      onPointerUp={commitDrag}
                      onTouchEnd={commitDrag}
                      onKeyUp={(e) => {
                        if (isRangeCommitKey(e.key)) {
                          commitDrag()
                        }
                      }}
                      onBlur={commitDrag}
                    />
                  </div>
                </div>

                <div className="flex flex-col gap-2">
                  <Label>{t("textEffectScopeLabel")}</Label>
                  <ToggleGroup
                    type="single"
                    value={appearance.textEffectScope}
                    onValueChange={(val) => {
                      if (val && TEXT_EFFECT_SCOPES.includes(val as SettingsTextEffectScope)) {
                        const nextScope = val as SettingsTextEffectScope
                        onPatchAppearance({
                          textReadabilityMode: "custom",
                          textEffectScope: nextScope,
                        })
                      }
                    }}
                  >
                    {TEXT_EFFECT_SCOPES.map((scope) => (
                      <ToggleGroupItem key={scope} value={scope}>
                        {t(`textEffectScopes.${scope}`)}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setFocusedField(null)
                      setDragState(null)
                      setHexInvalid(false)
                      latestHexRef.current = DEFAULT_CUSTOM_TEXT_COLOR
                      onPatchAppearance({ ...DEFAULT_TEXT_READABILITY_PRESET })
                    }}
                  >
                    <RotateCcwIcon className="size-4" aria-hidden />
                    {t("textResetRecommendedCta")}
                  </Button>
                  <Button type="submit" size="sm" variant="secondary" disabled={hasErrors}>
                    {t("textApplyTuningCta")}
                  </Button>
                </div>
              </form>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
})

const EMPTY_WP_CONFIG: Record<string, PrimitiveConfigValue> = {}

export function AppearanceTab() {
  const t = useTranslations("settings.appearance")
  const tSettings = useTranslations("settings")
  const tVal = useTranslations("settings.validation")
  const tPlugins = useTranslations("settings.plugins")
  const tCommon = useTranslations("common")
  const tPresets = useTranslations("theme.presets")
  const tTheme = useTranslations("theme")
  const { appearance, behavior, snapshot, updatePreferences, flushPreferences, applySnapshot } =
    useSettings()
  const [wallpaperBusy, setWallpaperBusy] = useState(false)
  const [restoreConfirmOpen, setRestoreConfirmOpen] = useState(false)

  const patchAppearance = useCallback(
    (patch: Partial<AppearanceSettings>, options?: ScheduleUpdateOptions) => {
      void updatePreferences({ appearance: patch }, options)
    },
    [updatePreferences]
  )

  const handleFlushPreferences = useCallback(() => {
    void flushPreferences()
  }, [flushPreferences])

  const isWallpaperActive = resolveActiveWallpaper(snapshot).active

  const wallpaperPlugin = snapshot?.plugins.discovered.find(
    (plugin) => plugin.id === DEFAULT_WALLPAPER_PLUGIN_ID
  )
  const externalWallpaper = snapshot?.plugins.discovered.find(
    (plugin) =>
      plugin.id !== DEFAULT_WALLPAPER_PLUGIN_ID &&
      plugin.enabled &&
      plugin.capabilities.includes("live-wallpaper")
  )
  const savedWpConfig =
    snapshot?.document.plugins.entries[DEFAULT_WALLPAPER_PLUGIN_ID]?.config ?? EMPTY_WP_CONFIG
  const wpConfig = useMemo<Record<string, PrimitiveConfigValue>>(
    () => ({
      ...(wallpaperPlugin?.config ?? EMPTY_WP_CONFIG),
      ...savedWpConfig,
    }),
    [savedWpConfig, wallpaperPlugin?.config]
  )
  const rawMode =
    typeof wpConfig.mode === "string" ? wpConfig.mode.trim().toLowerCase() : "off"
  const activeMode: BuiltinWallpaperMode = BUILTIN_WALLPAPER_MODES.includes(
    rawMode as BuiltinWallpaperMode
  )
    ? (rawMode as BuiltinWallpaperMode)
    : "off"

  const wpStateRef = useRef({ savedWpConfig, activeMode })
  useEffect(() => {
    wpStateRef.current = { savedWpConfig, activeMode }
  }, [activeMode, savedWpConfig])

  const handleSelectWallpaperMode = useCallback(
    (mode: string) => {
      void updatePreferences({
        plugins: {
          enabled: true,
          entries: {
            [DEFAULT_WALLPAPER_PLUGIN_ID]: {
              enabled: mode !== "off",
              source: "builtin",
              config: {
                ...wpStateRef.current.savedWpConfig,
                mode,
              },
            },
          },
        },
      })
    },
    [updatePreferences]
  )

  const handleUploadWallpaperMedia = useCallback(
    async (file: File) => {
      const sizeErr = validateUploadFileSize(file.size)
      if (sizeErr) {
        toast.error(tVal(sizeErr))
        return
      }
      setWallpaperBusy(true)
      try {
        const next = await uploadBrowserWallpaperMedia(file)
        applySnapshot(next)
        toast.success(t("wallpaperMediaUploaded"))
      } catch (error) {
        const codeKey = resolveSettingsErrorCodeKey(error)
        toast.error(codeKey ? tSettings(codeKey) : t("wallpaperMediaUploadFailed"))
      } finally {
        setWallpaperBusy(false)
      }
    },
    [applySnapshot, t, tSettings, tVal]
  )

  const handleRestoreWallpaperPlugin = useCallback(async () => {
    setWallpaperBusy(true)
    try {
      const next = await restoreBrowserDefaultPlugins()
      applySnapshot(next)
      toast.success(t("wallpaperRestored"))
    } catch (error) {
      const codeKey = resolveSettingsErrorCodeKey(error)
      toast.error(codeKey ? tSettings(codeKey) : t("wallpaperRestoreFailed"))
    } finally {
      setWallpaperBusy(false)
    }
  }, [applySnapshot, t, tSettings])

  const handleUseLocalMedia = useCallback(
    (assetPath: string) => {
      const nextMode = inferMediaKindFromAsset(assetPath)
      void updatePreferences({
        plugins: {
          enabled: true,
          entries: {
            [DEFAULT_WALLPAPER_PLUGIN_ID]: {
              enabled: true,
              source: "builtin",
              config: {
                ...wpStateRef.current.savedWpConfig,
                mode: nextMode,
                mediaSource: "local",
                mediaAsset: assetPath,
              },
            },
          },
        },
      })
    },
    [updatePreferences]
  )

  const handleApplyMediaUrl = useCallback(
    (url: string) => {
      const nextMode = inferMediaKindFromUrl(url)
      void updatePreferences({
        plugins: {
          enabled: true,
          entries: {
            [DEFAULT_WALLPAPER_PLUGIN_ID]: {
              enabled: true,
              source: "builtin",
              config: {
                ...wpStateRef.current.savedWpConfig,
                mode: nextMode,
                mediaSource: "url",
                mediaUrl: url,
              },
            },
          },
        },
      })
    },
    [updatePreferences]
  )

  const handleSaveWallpaperTuning = useCallback(
    (tuning: WallpaperTuningPayload, options?: ScheduleUpdateOptions) => {
      const { savedWpConfig: currentSavedConfig, activeMode: currentMode } = wpStateRef.current
      void updatePreferences(
        {
          plugins: {
            enabled: true,
            entries: {
              [DEFAULT_WALLPAPER_PLUGIN_ID]: {
                enabled: currentMode !== "off",
                source: "builtin",
                config: {
                  ...currentSavedConfig,
                  blurPx: tuning.blurPx,
                  dimOpacity: tuning.dimOpacity,
                  surfaceOpacity: tuning.surfaceOpacity,
                  speed: tuning.speed,
                  pauseWhenHidden: tuning.pauseWhenHidden,
                },
              },
            },
          },
        },
        options
      )
    },
    [updatePreferences]
  )

  return (
    <div className="flex flex-col gap-6">
      {/* Live preview card */}
      <Card>
        <CardHeader>
          <CardTitle>{t("previewTitle")}</CardTitle>
          <CardDescription>{t("previewDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div
            data-slot="text-preview-stage"
            className="flex flex-col gap-3 rounded-md border border-border bg-gradient-to-br from-primary/20 via-accent/35 to-success-soft/40 p-4"
          >
            <div className="flex flex-col gap-0.5">
              <h3 className="text-heading-md text-foreground">{t("previewFloatingTitle")}</h3>
              <p className="text-caption text-muted-foreground">{t("previewFloatingDesc")}</p>
            </div>

            <div
              data-slot="glass-preview-panel"
              className="rounded-md border border-border bg-card p-4 text-card-foreground"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-col gap-1">
                  <h4 className="text-heading-md">{t("previewProjectTitle")}</h4>
                  <code className="font-mono text-caption text-muted-foreground">
                    D:\Coding\PkgSteward\apps\web
                  </code>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="success">{t("previewCleanBadge")}</Badge>
                  <Badge variant="warning">{t("previewWarningBadge")}</Badge>
                  <Button type="button" size="sm" variant="secondary">
                    {t("previewSecondaryCta")}
                  </Button>
                  <Button type="button" size="sm">
                    {t("previewPrimaryCta")}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Theme Mode & Color Presets */}
      <Card>
        <CardHeader>
          <CardTitle>{t("themeSectionTitle")}</CardTitle>
          <CardDescription>{t("themeSectionDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-6">
          <div className="flex flex-col gap-2">
            <Label>{tTheme("label")}</Label>
            <ToggleGroup
              type="single"
              value={appearance.themeMode}
              onValueChange={(value) => {
                if (value && THEME_MODES.includes(value as SettingsThemeMode)) {
                  patchAppearance({ themeMode: value as SettingsThemeMode })
                }
              }}
            >
              <ToggleGroupItem value="light">
                <SunIcon className="size-4" aria-hidden />
                {tTheme("light")}
              </ToggleGroupItem>
              <ToggleGroupItem value="dark">
                <MoonIcon className="size-4" aria-hidden />
                {tTheme("dark")}
              </ToggleGroupItem>
              <ToggleGroupItem value="system">
                <MonitorIcon className="size-4" aria-hidden />
                {tTheme("system")}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          <div className="flex flex-col gap-2.5">
            <Label>{t("presetLabel")}</Label>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {THEME_PRESET_IDS.map((preset) => {
                const selected = appearance.themePreset === preset
                return (
                  <button
                    key={preset}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => patchAppearance({ themePreset: preset as SettingsThemePreset })}
                    className={cn(
                      "flex flex-col gap-3 rounded-md border p-3 text-left transition-colors focus-ring",
                      selected
                        ? "border-primary bg-primary/5 ring-1 ring-primary"
                        : "border-border bg-background hover:bg-muted/50"
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-body-sm font-semibold text-foreground">
                        {tPresets(preset)}
                      </span>
                      {selected && <CheckIcon className="size-4 text-primary" aria-hidden />}
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div
                        data-theme={preset}
                        data-surface-exempt="true"
                        className="flex items-center justify-between rounded-sm border border-border bg-background px-2.5 py-2"
                      >
                        <span className="text-caption font-medium text-foreground">Aa</span>
                        <span className="flex items-center gap-1">
                          <span className="size-3.5 rounded-full bg-primary" />
                          <span className="size-3.5 rounded-full bg-card border border-border" />
                        </span>
                      </div>
                      <div
                        data-theme={preset}
                        data-surface-exempt="true"
                        className="dark flex items-center justify-between rounded-sm border border-border bg-background px-2.5 py-2"
                      >
                        <span className="text-caption font-medium text-foreground">Aa</span>
                        <span className="flex items-center gap-1">
                          <span className="size-3.5 rounded-full bg-primary" />
                          <span className="size-3.5 rounded-full bg-card border border-border" />
                        </span>
                      </div>
                    </div>
                  </button>
                )
              })}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Surface Translucency & Apple Liquid Glass */}
      <SurfaceMaterialCard
        appearance={appearance}
        advancedMode={behavior.advancedMode}
        onPatchAppearance={patchAppearance}
        onFlushPreferences={handleFlushPreferences}
      />

      {/* Text Readability, Shadow & Custom Ink */}
      <TextReadabilityCard
        appearance={appearance}
        advancedMode={behavior.advancedMode}
        isWallpaperActive={isWallpaperActive}
        onPatchAppearance={patchAppearance}
        onFlushPreferences={handleFlushPreferences}
      />

      {/* Live Wallpaper Studio (Pre-installed Removable Plugin) */}
      {snapshot && (
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <SparklesIcon className="size-5 text-primary" aria-hidden />
                <CardTitle>{t("wallpaperTitle")}</CardTitle>
              </div>
              {wallpaperPlugin ? (
                <Badge variant={activeMode === "off" ? "secondary" : "success"}>
                  {activeMode === "off" ? t("wallpaperOffBadge") : t(`wallpaperModes.${activeMode}`)}
                </Badge>
              ) : (
                <Badge variant="outline">{t("wallpaperUninstalledBadge")}</Badge>
              )}
            </div>
            <CardDescription>{t("wallpaperDescription")}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {externalWallpaper && (
              <div className="flex items-center gap-2 rounded-md border border-border bg-primary/5 p-3 text-body-sm text-foreground">
                <SparklesIcon className="size-4 shrink-0 text-primary" aria-hidden />
                <span>
                  {t("externalWallpaperActiveNotice", { name: externalWallpaper.name })}
                </span>
              </div>
            )}

            {!wallpaperPlugin ? (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-background p-4">
                <p className="text-body-sm text-muted-foreground">
                  {t("wallpaperUninstalledHint")}
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={wallpaperBusy}
                  onClick={() => setRestoreConfirmOpen(true)}
                >
                  <RotateCcwIcon className="size-4" aria-hidden />
                  {t("restoreWallpaperCta")}
                </Button>
                <AlertDialog
                  open={restoreConfirmOpen}
                  onOpenChange={(open) => {
                    if (!open && !wallpaperBusy) setRestoreConfirmOpen(false)
                  }}
                >
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>{tPlugins("restoreConfirmTitle")}</AlertDialogTitle>
                      <AlertDialogDescription>{tPlugins("restoreConfirmDescription")}</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel disabled={wallpaperBusy}>{tCommon("cancel")}</AlertDialogCancel>
                      <Button
                        type="button"
                        disabled={wallpaperBusy}
                        onClick={async () => {
                          try {
                            await handleRestoreWallpaperPlugin()
                          } finally {
                            setRestoreConfirmOpen(false)
                          }
                        }}
                      >
                        {wallpaperBusy ? tCommon("loading") : tPlugins("restoreConfirmCta")}
                      </Button>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>
            ) : (
              <>
                <div className="flex flex-col gap-3 rounded-md border border-border bg-background p-4">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-body-sm font-semibold text-foreground">
                      {t("wallpaperBuiltinSectionTitle")}
                    </span>
                    <span className="text-caption text-muted-foreground">
                      {t("wallpaperBuiltinSectionDesc")}
                    </span>
                  </div>
                  <ToggleGroup
                    type="single"
                    value={activeMode === "image" || activeMode === "video" ? "" : activeMode}
                    onValueChange={(val) => {
                      if (val) handleSelectWallpaperMode(val)
                    }}
                  >
                    {BUILTIN_WALLPAPER_ANIMATION_MODES.map((mode) => (
                      <ToggleGroupItem key={mode} value={mode}>
                        {t(`wallpaperModes.${mode}`)}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                </div>

                <CustomWallpaperMediaPanel
                  key={`${resolveWallpaperMediaSource(wpConfig)}|${String(wpConfig.mediaAsset ?? "")}|${String(wpConfig.mediaUrl ?? "")}`}
                  wpConfig={wpConfig}
                  activeMode={activeMode}
                  busy={wallpaperBusy}
                  onUploadLocalFile={handleUploadWallpaperMedia}
                  onUseLocalMedia={handleUseLocalMedia}
                  onApplyMediaUrl={handleApplyMediaUrl}
                />

                {behavior.advancedMode && (
                  <WallpaperTuningForm
                    wpConfig={wpConfig}
                    onSave={handleSaveWallpaperTuning}
                    onFlush={handleFlushPreferences}
                  />
                )}
              </>
            )}
          </CardContent>
        </Card>
      )}

      {/* Typography */}
      <Card>
        <CardHeader>
          <CardTitle>{t("typographySectionTitle")}</CardTitle>
          <CardDescription>{t("typographySectionDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          <div className="flex flex-col gap-2">
            <Label>{t("fontFamilyLabel")}</Label>
            <ToggleGroup
              type="single"
              value={appearance.fontFamily}
              onValueChange={(val) => {
                if (val && BODY_FONTS.includes(val as SettingsFontFamily)) {
                  patchAppearance({ fontFamily: val as SettingsFontFamily })
                }
              }}
            >
              {BODY_FONTS.map((font) => (
                <ToggleGroupItem key={font} value={font}>
                  {t(`fonts.${font}`)}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>

          {behavior.advancedMode && (
            <div className="flex flex-col gap-2">
              <Label>{t("monoFontLabel")}</Label>
              <ToggleGroup
                type="single"
                value={appearance.monoFontFamily}
                onValueChange={(val) => {
                  if (val && MONO_FONTS.includes(val as SettingsMonoFontFamily)) {
                    patchAppearance({ monoFontFamily: val as SettingsMonoFontFamily })
                  }
                }}
              >
                {MONO_FONTS.map((mono) => (
                  <ToggleGroupItem key={mono} value={mono} className="font-mono">
                    {t(`monoFonts.${mono}`)}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
          )}

          <div className="flex flex-col gap-2">
            <Label>{t("fontScaleLabel")}</Label>
            <ToggleGroup
              type="single"
              value={String(appearance.fontScale)}
              onValueChange={(val) => {
                const parsed = Number(val)
                if (val && FONT_SCALES.includes(parsed as SettingsFontScale)) {
                  patchAppearance({ fontScale: parsed as SettingsFontScale })
                }
              }}
            >
              {FONT_SCALES.map((scale) => (
                <ToggleGroupItem key={scale} value={String(scale)}>
                  {scale}%
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>

          {behavior.advancedMode && (
            <div className="flex flex-col gap-2">
              <Label>{t("lineHeightLabel")}</Label>
              <ToggleGroup
                type="single"
                value={appearance.lineHeight}
                onValueChange={(val) => {
                  if (val && LINE_HEIGHTS.includes(val as SettingsLineHeight)) {
                    patchAppearance({ lineHeight: val as SettingsLineHeight })
                  }
                }}
              >
                {LINE_HEIGHTS.map((lh) => (
                  <ToggleGroupItem key={lh} value={lh}>
                    {t(`lineHeights.${lh}`)}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Shape, Density, Content Width & Shell Layout */}
      <Card>
        <CardHeader>
          <CardTitle>{t("layoutSectionTitle")}</CardTitle>
          <CardDescription>{t("layoutSectionDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          <div className="flex flex-col gap-2">
            <Label>{t("navigationLayoutLabel")}</Label>
            <div className="grid gap-3 sm:grid-cols-2">
              {NAV_LAYOUTS.map((layout) => {
                const selected = appearance.navigationLayout === layout
                const Icon = layout === "topbar" ? PanelTopIcon : PanelLeftIcon
                return (
                  <button
                    key={layout}
                    type="button"
                    aria-pressed={selected}
                    onClick={() =>
                      patchAppearance({
                        navigationLayout: layout as SettingsNavigationLayout,
                      })
                    }
                    className={cn(
                      "flex items-center justify-between gap-3 rounded-md border p-3.5 text-left transition-colors focus-ring",
                      selected
                        ? "border-primary bg-primary/5 ring-1 ring-primary"
                        : "border-border bg-background hover:bg-muted/50"
                    )}
                  >
                    <div className="flex items-center gap-3">
                      <Icon className="size-5 shrink-0 text-primary" aria-hidden />
                      <div className="flex flex-col gap-0.5">
                        <span className="text-body-sm font-semibold text-foreground">
                          {t(`navLayouts.${layout}`)}
                        </span>
                        <span className="text-caption text-muted-foreground">
                          {t(`navLayouts.${layout}Desc`)}
                        </span>
                      </div>
                    </div>
                    {selected && <CheckIcon className="size-4 text-primary" aria-hidden />}
                  </button>
                )
              })}
            </div>
          </div>

          {behavior.advancedMode && appearance.navigationLayout === "sidebar" && (
            <label className="flex cursor-pointer items-center gap-3 rounded-md border border-border bg-background p-3 select-none">
              <Checkbox
                checked={appearance.sidebarCollapsed}
                onCheckedChange={(val) => patchAppearance({ sidebarCollapsed: val === true })}
              />
              <div className="flex flex-col gap-0.5">
                <span className="text-body-sm font-medium text-foreground">
                  {t("sidebarCollapsedLabel")}
                </span>
                <span className="text-caption text-muted-foreground">
                  {t("sidebarCollapsedDesc")}
                </span>
              </div>
            </label>
          )}

          {behavior.advancedMode && (
            <>
              <div className="flex flex-col gap-2">
                <Label>{t("radiusLabel")}</Label>
                <ToggleGroup
                  type="single"
                  value={appearance.radius}
                  onValueChange={(val) => {
                    if (val && RADIUS_MODES.includes(val as SettingsRadius)) {
                      patchAppearance({ radius: val as SettingsRadius })
                    }
                  }}
                >
                  {RADIUS_MODES.map((rad) => (
                    <ToggleGroupItem key={rad} value={rad}>
                      {t(`radii.${rad}`)}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>

              <div className="flex flex-col gap-2">
                <Label>{t("densityLabel")}</Label>
                <ToggleGroup
                  type="single"
                  value={appearance.density}
                  onValueChange={(val) => {
                    if (val && DENSITY_MODES.includes(val as SettingsDensity)) {
                      patchAppearance({ density: val as SettingsDensity })
                    }
                  }}
                >
                  {DENSITY_MODES.map((den) => (
                    <ToggleGroupItem key={den} value={den}>
                      {t(`densities.${den}`)}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>

              <div className="flex flex-col gap-2">
                <Label>{t("contentWidthLabel")}</Label>
                <ToggleGroup
                  type="single"
                  value={appearance.contentWidth}
                  onValueChange={(val) => {
                    if (val && CONTENT_WIDTHS.includes(val as SettingsContentWidth)) {
                      patchAppearance({ contentWidth: val as SettingsContentWidth })
                    }
                  }}
                >
                  {CONTENT_WIDTHS.map((width) => (
                    <ToggleGroupItem key={width} value={width}>
                      {t(`widths.${width}`)}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* Accessibility (Advanced) */}
      {behavior.advancedMode && (
        <Card>
          <CardHeader>
            <CardTitle>{t("accessibilityTitle")}</CardTitle>
            <CardDescription>{t("accessibilityDescription")}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <Label>{t("reducedMotionLabel")}</Label>
              <ToggleGroup
                type="single"
                value={appearance.reducedMotion}
                onValueChange={(val) => {
                  if (val && REDUCED_MOTION_MODES.includes(val as SettingsReducedMotion)) {
                    patchAppearance({ reducedMotion: val as SettingsReducedMotion })
                  }
                }}
              >
                {REDUCED_MOTION_MODES.map((motion) => (
                  <ToggleGroupItem key={motion} value={motion}>
                    {t(`motions.${motion}`)}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            </div>

            <label className="flex cursor-pointer items-center gap-3 rounded-md border border-border bg-background p-3 select-none">
              <Checkbox
                checked={appearance.highContrastBorders}
                onCheckedChange={(val) => patchAppearance({ highContrastBorders: val === true })}
              />
              <div className="flex flex-col gap-0.5">
                <span className="text-body-sm font-medium text-foreground">
                  {t("highContrastBordersLabel")}
                </span>
                <span className="text-caption text-muted-foreground">
                  {t("highContrastBordersDesc")}
                </span>
              </div>
            </label>
          </CardContent>
        </Card>
      )}
    </div>
  )
}
