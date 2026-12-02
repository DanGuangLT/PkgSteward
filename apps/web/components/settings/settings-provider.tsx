"use client"

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { useTheme } from "next-themes"
import { toast } from "sonner"
import { useTranslations } from "next-intl"

import { setUserLocale } from "@/i18n/locale"
import { isLocale } from "@/i18n/config"
import { getBrowserSettings, updateBrowserPreferences } from "@/lib/api/settings/settings-browser"
import { setAppearanceCookie } from "@/lib/settings/appearance-cookie"
import {
  applyAppearanceToDocument,
  DEFAULT_BEHAVIOR,
  sanitizeAppearance,
} from "@/lib/settings/appearance-prefs"
import {
  createPreferencesCoordinator,
  type PreferencesCoordinator,
  type ScheduleUpdateOptions,
} from "@/lib/settings/preferences-coordinator"
import {
  getDefaultNavigationStore,
  invalidateNavigationSnapshots,
} from "@/lib/ui/navigation-store"
import type {
  AppearanceSettings,
  BehaviorSettings,
  PreferencesPatch,
  ServerSettings,
  SettingsSnapshot,
} from "@/lib/settings/types"

interface SettingsContextValue {
  appearance: AppearanceSettings
  behavior: BehaviorSettings
  snapshot: SettingsSnapshot | null
  restartRequiredFields: (keyof ServerSettings)[]
  loading: boolean
  settingsOpen: boolean
  setSettingsOpen: (open: boolean) => void
  openSettings: () => void
  closeSettings: () => void
  updatePreferences: (
    patch: PreferencesPatch,
    options?: ScheduleUpdateOptions
  ) => Promise<SettingsSnapshot | null>
  flushPreferences: () => Promise<SettingsSnapshot | null>
  applySnapshot: (next: SettingsSnapshot) => void
  refreshSettings: () => Promise<SettingsSnapshot | null>
}

const SettingsContext = createContext<SettingsContextValue | null>(null)

export function SettingsProvider({
  initialAppearance,
  initialLocale,
  children,
}: {
  initialAppearance: AppearanceSettings
  initialLocale: string
  children: React.ReactNode
}) {
  const t = useTranslations("settings.messages")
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
  const [snapshot, setSnapshot] = useState<SettingsSnapshot | null>(null)
  const [restartRequiredFields, setRestartRequiredFields] = useState<(keyof ServerSettings)[]>([])
  const [loading, setLoading] = useState(true)
  const [settingsOpen, setSettingsOpenState] = useState(false)

  const snapshotRef = useRef<SettingsSnapshot | null>(null)
  const callbacksRef = useRef({ router, setTheme, t })
  const coordinatorRef = useRef<PreferencesCoordinator | null>(null)

  useEffect(() => {
    callbacksRef.current = { router, setTheme, t }
  }, [router, setTheme, t])

  useEffect(() => {
    snapshotRef.current = snapshot
  }, [snapshot])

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
        onStateChange: (next) => {
          snapshotRef.current = next.snapshot
          setAppearance(next.appearance)
          setBehavior(next.behavior)
          setSnapshot(next.snapshot)
          setRestartRequiredFields(next.restartRequiredFields)

          if (typeof document !== "undefined") {
            applyAppearanceToDocument(document, next.appearance)
          }
          callbacksRef.current.setTheme(next.appearance.themeMode)
        },
        onSettled: () => {
          invalidateNavigationSnapshots("settings")
        },
        onError: ({ error }) => {
          toast.error(
            error instanceof Error ? error.message : callbacksRef.current.t("saveFailed")
          )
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

  const refreshSettings = useCallback(async (): Promise<SettingsSnapshot | null> => {
    try {
      const next = await getBrowserSettings()
      getCoordinator().applyAuthoritativeSnapshot(next)
      return next
    } catch {
      return null
    } finally {
      setLoading(false)
    }
  }, [getCoordinator])

  useEffect(() => {
    return getDefaultNavigationStore().subscribeRemoteMutation((reason) => {
      if (reason === "settings") {
        void refreshSettings()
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
      setSettingsOpenState(open)
      if (!open) {
        void getCoordinator().flush()
        return
      }
      if (!snapshotRef.current) {
        void refreshSettings()
      }
    },
    [getCoordinator, refreshSettings]
  )

  const openSettings = useCallback(() => {
    setSettingsOpen(true)
  }, [setSettingsOpen])

  const closeSettings = useCallback(() => {
    setSettingsOpenState(false)
    void getCoordinator().flush()
  }, [getCoordinator])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key === ",") {
        if (typeof window !== "undefined" && window.location.pathname === "/settings") {
          return
        }
        event.preventDefault()
        setSettingsOpenState((prev) => {
          const next = !prev
          if (!next) {
            void getCoordinator().flush()
          } else if (!snapshotRef.current) {
            void refreshSettings()
          }
          return next
        })
      }
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [getCoordinator, refreshSettings])

  return (
    <SettingsContext.Provider
      value={{
        appearance,
        behavior,
        snapshot,
        restartRequiredFields,
        loading,
        settingsOpen,
        setSettingsOpen,
        openSettings,
        closeSettings,
        updatePreferences,
        flushPreferences,
        applySnapshot,
        refreshSettings,
      }}
    >
      {children}
    </SettingsContext.Provider>
  )
}

export function useSettingsOptional(): SettingsContextValue | null {
  return useContext(SettingsContext)
}

export function useSettings(): SettingsContextValue {
  const ctx = useContext(SettingsContext)
  if (!ctx) throw new Error("useSettings must be used inside SettingsProvider")
  return ctx
}
