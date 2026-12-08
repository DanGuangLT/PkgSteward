"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { useRouter } from "next/navigation"
import { useTheme } from "next-themes"
import { toast } from "sonner"
import { useTranslations } from "next-intl"

import { setUserLocale } from "@/i18n/locale"
import { isLocale } from "@/i18n/config"
import { getBrowserSettings, updateBrowserPreferences } from "@/lib/api/settings/settings-browser"
import { setAppearanceCookie } from "@/lib/settings/appearance-cookie"
import {
  appearanceEquals,
  applyAppearanceToDocument,
  DEFAULT_BEHAVIOR,
  sanitizeAppearance,
} from "@/lib/settings/appearance-prefs"
import {
  createPreferencesCoordinator,
  type PreferencesCoordinator,
  type ScheduleUpdateOptions,
} from "@/lib/settings/preferences-coordinator"
import { shouldToggleSettingsModalShortcut } from "@/lib/settings/dialog-guards"
import { resolveSettingsErrorKey } from "@/lib/settings/settings-error"
import {
  resolveActiveWallpaper,
  resolvedWallpaperEquals,
  type ResolvedWallpaper,
} from "@/lib/settings/wallpaper-presets"
import {
  broadcastNavigationMutation,
  getDefaultNavigationStore,
  invalidateNavigationSnapshots,
} from "@/lib/ui/navigation-store"
import type {
  AppearanceSettings,
  BehaviorSettings,
  PreferencesPatch,
  ServerSettings,
  SettingsNavigationLayout,
  SettingsReducedMotion,
  SettingsSnapshot,
  SettingsThemeMode,
} from "@/lib/settings/types"

export interface SettingsActionsValue {
  updatePreferences: (
    patch: PreferencesPatch,
    options?: ScheduleUpdateOptions
  ) => Promise<SettingsSnapshot | null>
  flushPreferences: () => Promise<SettingsSnapshot | null>
  applySnapshot: (next: SettingsSnapshot) => void
  refreshSettings: (options?: { silent?: boolean }) => Promise<SettingsSnapshot | null>
  setSettingsOpen: (open: boolean) => void
  openSettings: () => void
  closeSettings: () => void
  acquireModalBusy: () => () => void
  isModalDismissBlocked: () => boolean
}

export interface SettingsModalValue {
  settingsOpen: boolean
  hasRestartPending: boolean
  setSettingsOpen: (open: boolean) => void
  openSettings: () => void
  closeSettings: () => void
  isModalDismissBlocked: () => boolean
}

export interface SettingsLayoutValue {
  navigationLayout: SettingsNavigationLayout
  sidebarCollapsed: boolean
}

export interface SettingsWallpaperValue {
  resolved: ResolvedWallpaper
  themeKey: string
  reducedMotion: SettingsReducedMotion
}

interface SettingsContextValue extends SettingsActionsValue {
  appearance: AppearanceSettings
  behavior: BehaviorSettings
  snapshot: SettingsSnapshot | null
  restartRequiredFields: (keyof ServerSettings)[]
  loading: boolean
  settingsOpen: boolean
}

function behaviorEquals(a: BehaviorSettings, b: BehaviorSettings): boolean {
  return (
    a.locale === b.locale &&
    a.defaultConsoleShell === b.defaultConsoleShell &&
    a.defaultPageSize === b.defaultPageSize &&
    a.paginationEnabled === b.paginationEnabled &&
    a.showPageSizeSelector === b.showPageSizeSelector &&
    a.scrollToTopOnPageChange === b.scrollToTopOnPageChange &&
    a.autoRefreshOnFocus === b.autoRefreshOnFocus &&
    a.confirmBeforeNavigation === b.confirmBeforeNavigation &&
    a.dateFormat === b.dateFormat &&
    a.showDesignSystemInNav === b.showDesignSystemInNav &&
    a.advancedMode === b.advancedMode
  )
}

function stringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

const SettingsContext = createContext<SettingsContextValue | null>(null)
const SettingsActionsContext = createContext<SettingsActionsValue | null>(null)
const SettingsBehaviorContext = createContext<BehaviorSettings | null>(null)
const SettingsModalContext = createContext<SettingsModalValue | null>(null)
const SettingsLayoutContext = createContext<SettingsLayoutValue | null>(null)
const SettingsWallpaperContext = createContext<SettingsWallpaperValue | null>(null)

export function SettingsProvider({
  initialAppearance,
  initialLocale,
  children,
}: {
  initialAppearance: AppearanceSettings
  initialLocale: string
  children: React.ReactNode
}) {
  const t = useTranslations("settings")
  const router = useRouter()
  const { setTheme } = useTheme()

  const [initialState] = useState<{
    appearance: AppearanceSettings
    behavior: BehaviorSettings
  }>(() => ({
    appearance: sanitizeAppearance(initialAppearance),
    behavior: {
      ...DEFAULT_BEHAVIOR,
      locale: isLocale(initialLocale) ? initialLocale : DEFAULT_BEHAVIOR.locale,
    },
  }))

  const [appearance, setAppearance] = useState<AppearanceSettings>(initialState.appearance)
  const [behavior, setBehavior] = useState<BehaviorSettings>(initialState.behavior)
  const [layout, setLayout] = useState<SettingsLayoutValue>(() => ({
    navigationLayout: initialState.appearance.navigationLayout,
    sidebarCollapsed: initialState.appearance.sidebarCollapsed,
  }))
  const [wallpaper, setWallpaper] = useState<SettingsWallpaperValue>(() => ({
    resolved: { active: false },
    themeKey: `${initialState.appearance.themeMode}:${initialState.appearance.themePreset}`,
    reducedMotion: initialState.appearance.reducedMotion,
  }))
  const [snapshot, setSnapshot] = useState<SettingsSnapshot | null>(null)
  const [restartRequiredFields, setRestartRequiredFields] = useState<(keyof ServerSettings)[]>([])
  const [loading, setLoading] = useState(true)
  const [settingsOpen, setSettingsOpenState] = useState(false)

  const snapshotRef = useRef<SettingsSnapshot | null>(null)
  const settingsOpenRef = useRef(false)
  const callbacksRef = useRef({ router, setTheme, t })
  const coordinatorRef = useRef<PreferencesCoordinator | null>(null)
  const lastThemeModeRef = useRef<SettingsThemeMode | null>(null)
  const previewRafRef = useRef<number | null>(null)
  const pendingPreviewAppearanceRef = useRef<AppearanceSettings | null>(null)
  const modalBusyCountRef = useRef(0)

  const hasOpenAlertDialog = useCallback(() => {
    return typeof document !== "undefined" && Boolean(document.querySelector('[data-slot="alert-dialog-content"]'))
  }, [])

  const isModalDismissBlocked = useCallback(() => {
    return modalBusyCountRef.current > 0 || hasOpenAlertDialog()
  }, [hasOpenAlertDialog])

  const acquireModalBusy = useCallback(() => {
    modalBusyCountRef.current += 1
    let released = false
    return () => {
      if (released) return
      released = true
      modalBusyCountRef.current = Math.max(0, modalBusyCountRef.current - 1)
    }
  }, [])

  useEffect(() => {
    callbacksRef.current = { router, setTheme, t }
  }, [router, setTheme, t])

  useEffect(() => {
    snapshotRef.current = snapshot
  }, [snapshot])

  useEffect(() => {
    settingsOpenRef.current = settingsOpen
  }, [settingsOpen])

  const getCoordinator = useCallback((): PreferencesCoordinator => {
    if (!coordinatorRef.current) {
      coordinatorRef.current = createPreferencesCoordinator({
        initialAppearance: initialState.appearance,
        initialBehavior: initialState.behavior,
        initialSnapshot: null,
        sendPatch: (patch) => updateBrowserPreferences(patch),
        syncAppearanceCookie: (prefs) => setAppearanceCookie(prefs),
        syncLocaleCookie: async (locale) => {
          await setUserLocale(locale)
          callbacksRef.current.router.refresh()
        },
        onLiveAppearancePreview: (prefs) => {
          pendingPreviewAppearanceRef.current = prefs
          if (typeof window === "undefined" || typeof document === "undefined") return
          if (previewRafRef.current !== null) return
          previewRafRef.current = window.requestAnimationFrame(() => {
            previewRafRef.current = null
            const latest = pendingPreviewAppearanceRef.current
            pendingPreviewAppearanceRef.current = null
            if (latest) {
              applyAppearanceToDocument(document, latest)
            }
          })
        },
        onStateChange: (next) => {
          if (previewRafRef.current !== null && typeof window !== "undefined") {
            window.cancelAnimationFrame(previewRafRef.current)
            previewRafRef.current = null
          }
          pendingPreviewAppearanceRef.current = null

          snapshotRef.current = next.snapshot
          setAppearance((prev) => (appearanceEquals(prev, next.appearance) ? prev : next.appearance))
          setBehavior((prev) => (behaviorEquals(prev, next.behavior) ? prev : next.behavior))
          setLayout((prev) =>
            prev.navigationLayout === next.appearance.navigationLayout &&
            prev.sidebarCollapsed === next.appearance.sidebarCollapsed
              ? prev
              : {
                  navigationLayout: next.appearance.navigationLayout,
                  sidebarCollapsed: next.appearance.sidebarCollapsed,
                }
          )
          const nextResolvedWallpaper = resolveActiveWallpaper(next.snapshot)
          const nextThemeKey = `${next.appearance.themeMode}:${next.appearance.themePreset}`
          const nextReducedMotion = next.appearance.reducedMotion
          setWallpaper((prev) =>
            resolvedWallpaperEquals(prev.resolved, nextResolvedWallpaper) &&
            prev.themeKey === nextThemeKey &&
            prev.reducedMotion === nextReducedMotion
              ? prev
              : {
                  resolved: nextResolvedWallpaper,
                  themeKey: nextThemeKey,
                  reducedMotion: nextReducedMotion,
                }
          )
          setSnapshot(next.snapshot)
          setRestartRequiredFields((prev) =>
            stringArraysEqual(prev, next.restartRequiredFields) ? prev : next.restartRequiredFields
          )

          if (typeof document !== "undefined") {
            applyAppearanceToDocument(document, next.appearance)
          }
          if (lastThemeModeRef.current !== next.appearance.themeMode) {
            lastThemeModeRef.current = next.appearance.themeMode
            callbacksRef.current.setTheme(next.appearance.themeMode)
          }
        },
        onSettled: () => {
          broadcastNavigationMutation("settings")
        },
        onError: ({ error }) => {
          toast.error(callbacksRef.current.t(resolveSettingsErrorKey(error, "saveFailed")))
        },
      })
    }
    return coordinatorRef.current
  }, [initialState])

  const applySnapshot = useCallback(
    (next: SettingsSnapshot) => {
      getCoordinator().applyAuthoritativeSnapshot(next)
      invalidateNavigationSnapshots("settings")
    },
    [getCoordinator]
  )

  const refreshSettings = useCallback(
    async (options?: { silent?: boolean }): Promise<SettingsSnapshot | null> => {
      try {
        const next = await getBrowserSettings()
        getCoordinator().applyAuthoritativeSnapshot(next)
        return next
      } catch (error) {
        if (!options?.silent) {
          toast.error(callbacksRef.current.t(resolveSettingsErrorKey(error, "refreshFailed")))
        }
        return null
      } finally {
        setLoading(false)
      }
    },
    [getCoordinator]
  )

  useEffect(() => {
    return getDefaultNavigationStore().subscribeRemoteMutation((reason) => {
      if (reason === "settings") {
        void refreshSettings({ silent: true })
      }
    })
  }, [refreshSettings])

  useEffect(() => {
    const coordinator = getCoordinator()
    const controller = new AbortController()
    getBrowserSettings(controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return
        coordinator.applyHydratedSnapshot(next)
      })
      .catch(() => {
        // Khi API tắt hoặc offline, giữ giao diện sạch từ cookie.
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [getCoordinator])

  const flushPreferences = useCallback((): Promise<SettingsSnapshot | null> => {
    return getCoordinator().flush()
  }, [getCoordinator])

  useEffect(() => {
    const coordinator = getCoordinator()
    const onPageHide = () => {
      void coordinator.flush()
    }
    window.addEventListener("pagehide", onPageHide)
    return () => {
      window.removeEventListener("pagehide", onPageHide)
      if (previewRafRef.current !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(previewRafRef.current)
        previewRafRef.current = null
      }
      pendingPreviewAppearanceRef.current = null
      coordinator.dispose()
    }
  }, [getCoordinator])

  const updatePreferences = useCallback(
    async (
      patch: PreferencesPatch,
      options?: ScheduleUpdateOptions
    ): Promise<SettingsSnapshot | null> => {
      return getCoordinator().scheduleUpdate(patch, options)
    },
    [getCoordinator]
  )

  const setSettingsOpen = useCallback(
    (open: boolean) => {
      if (!open && isModalDismissBlocked()) {
        return
      }
      setSettingsOpenState(open)
      if (!open) {
        void getCoordinator().flush()
        return
      }
      if (!snapshotRef.current) {
        void refreshSettings({ silent: true })
      }
    },
    [getCoordinator, isModalDismissBlocked, refreshSettings]
  )

  const openSettings = useCallback(() => {
    setSettingsOpen(true)
  }, [setSettingsOpen])

  const closeSettings = useCallback(() => {
    if (isModalDismissBlocked()) return
    setSettingsOpenState(false)
    void getCoordinator().flush()
  }, [getCoordinator, isModalDismissBlocked])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const pathname = typeof window !== "undefined" ? window.location.pathname : null
      if (
        !shouldToggleSettingsModalShortcut({
          key: event.key,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
          repeat: event.repeat,
          isComposing: event.isComposing,
          pathname,
          hasOpenAlertDialog: hasOpenAlertDialog(),
          isBusy: modalBusyCountRef.current > 0,
        })
      ) {
        return
      }
      event.preventDefault()
      setSettingsOpen(!settingsOpenRef.current)
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [hasOpenAlertDialog, setSettingsOpen])

  const actionsValue = useMemo<SettingsActionsValue>(
    () => ({
      updatePreferences,
      flushPreferences,
      applySnapshot,
      refreshSettings,
      setSettingsOpen,
      openSettings,
      closeSettings,
      acquireModalBusy,
      isModalDismissBlocked,
    }),
    [
      acquireModalBusy,
      applySnapshot,
      closeSettings,
      flushPreferences,
      isModalDismissBlocked,
      openSettings,
      refreshSettings,
      setSettingsOpen,
      updatePreferences,
    ]
  )

  const hasRestartPending = restartRequiredFields.length > 0
  const modalValue = useMemo<SettingsModalValue>(
    () => ({
      settingsOpen,
      hasRestartPending,
      setSettingsOpen,
      openSettings,
      closeSettings,
      isModalDismissBlocked,
    }),
    [closeSettings, hasRestartPending, isModalDismissBlocked, openSettings, setSettingsOpen, settingsOpen]
  )

  const fullValue = useMemo<SettingsContextValue>(
    () => ({
      appearance,
      behavior,
      snapshot,
      restartRequiredFields,
      loading,
      settingsOpen,
      ...actionsValue,
    }),
    [actionsValue, appearance, behavior, loading, restartRequiredFields, settingsOpen, snapshot]
  )

  return (
    <SettingsActionsContext.Provider value={actionsValue}>
      <SettingsBehaviorContext.Provider value={behavior}>
        <SettingsModalContext.Provider value={modalValue}>
          <SettingsLayoutContext.Provider value={layout}>
            <SettingsWallpaperContext.Provider value={wallpaper}>
              <SettingsContext.Provider value={fullValue}>{children}</SettingsContext.Provider>
            </SettingsWallpaperContext.Provider>
          </SettingsLayoutContext.Provider>
        </SettingsModalContext.Provider>
      </SettingsBehaviorContext.Provider>
    </SettingsActionsContext.Provider>
  )
}

export function useSettingsActionsOptional(): SettingsActionsValue | null {
  return useContext(SettingsActionsContext)
}

export function useSettingsActions(): SettingsActionsValue {
  const ctx = useContext(SettingsActionsContext)
  if (!ctx) throw new Error("useSettingsActions must be used inside SettingsProvider")
  return ctx
}

export function useSettingsBehaviorOptional(): BehaviorSettings | null {
  return useContext(SettingsBehaviorContext)
}

export function useSettingsBehavior(): BehaviorSettings {
  const ctx = useContext(SettingsBehaviorContext)
  if (!ctx) throw new Error("useSettingsBehavior must be used inside SettingsProvider")
  return ctx
}

export function useSettingsModalOptional(): SettingsModalValue | null {
  return useContext(SettingsModalContext)
}

export function useSettingsModal(): SettingsModalValue {
  const ctx = useContext(SettingsModalContext)
  if (!ctx) throw new Error("useSettingsModal must be used inside SettingsProvider")
  return ctx
}

export function useSettingsLayoutOptional(): SettingsLayoutValue | null {
  return useContext(SettingsLayoutContext)
}

export function useSettingsLayout(): SettingsLayoutValue {
  const ctx = useContext(SettingsLayoutContext)
  if (!ctx) throw new Error("useSettingsLayout must be used inside SettingsProvider")
  return ctx
}

export function useSettingsWallpaperOptional(): SettingsWallpaperValue | null {
  return useContext(SettingsWallpaperContext)
}

export function useSettingsOptional(): SettingsContextValue | null {
  return useContext(SettingsContext)
}

export function useSettings(): SettingsContextValue {
  const ctx = useContext(SettingsContext)
  if (!ctx) throw new Error("useSettings must be used inside SettingsProvider")
  return ctx
}
