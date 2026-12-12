import { test } from "node:test"
import assert from "node:assert/strict"

import { DEFAULT_APPEARANCE, DEFAULT_BEHAVIOR, sanitizeAppearance } from "./appearance-prefs.ts"
import {
  applyOptimisticPreferencesToSnapshot,
  createPreferencesCoordinator,
  mergePreferencesPatch,
} from "./preferences-coordinator.ts"

function makeSnapshot(overrides = {}) {
  const appearance = sanitizeAppearance({
    ...DEFAULT_APPEARANCE,
    ...(overrides.appearance ?? {}),
  })
  const behavior = {
    ...DEFAULT_BEHAVIOR,
    ...(overrides.behavior ?? {}),
  }
  const wpEntry = {
    enabled: true,
    source: "builtin",
    config: {
      mode: "off",
      blurPx: 8,
      dimOpacity: 30,
      surfaceOpacity: 86,
      speed: 100,
      pauseWhenHidden: true,
      ...(overrides.wpConfig ?? {}),
    },
  }
  const entries = overrides.entries ?? {
    "wallpaper-engine": wpEntry,
  }
  return {
    document: {
      schemaVersion: 1,
      runtime: {
        scanRootPaths: "*",
        maxScanDepth: 0,
        scanTimeoutMs: null,
        npmCommandTimeoutMs: null,
      },
      server: {
        mode: "development",
        host: "127.0.0.1",
        port: 24681,
        globalPrefix: "api",
        version: "1",
        listOriginCors: "http://localhost:24680",
        exportSwaggerApiJson: true,
      },
      endpoints: {
        npmRegistryOrigin: "https://registry.npmjs.org",
        yarnRegistryOrigin: "https://registry.yarnpkg.com",
        npmWebHosts: ["npmjs.com", "www.npmjs.com"],
        githubOrigin: "https://github.com",
        githubCodeloadOrigin: "https://codeload.github.com",
        advisoryAllowedHosts: ["github.com", "www.npmjs.com"],
      },
      appearance,
      behavior,
      plugins: {
        enabled: overrides.pluginsEnabled ?? true,
        directory: null,
        allowLocalPlugins: true,
        trustedRegistries: [],
        removedPreinstalled: [],
        entries,
      },
      desktop: {},
    },
    sources: {
      runtime: {
        scanRootPaths: "default",
        maxScanDepth: "default",
        scanTimeoutMs: "default",
        npmCommandTimeoutMs: "default",
      },
      server: {
        mode: "default",
        host: "default",
        port: "default",
        globalPrefix: "default",
        version: "default",
        listOriginCors: "default",
        exportSwaggerApiJson: "default",
      },
      endpoints: {
        npmRegistryOrigin: "default",
        yarnRegistryOrigin: "default",
        npmWebHosts: "default",
        githubOrigin: "default",
        githubCodeloadOrigin: "default",
        advisoryAllowedHosts: "default",
      },
    },
    restartRequiredFields: [],
    availableDrives: ["C:\\", "D:\\"],
    systemPaths: {
      settingsFilePath: "D:\\PkgStewardLog\\settings.json",
      dataDir: "D:\\PkgStewardLog",
      logsDir: "D:\\PkgStewardLog\\logs",
      cacheDir: "D:\\PkgStewardLog\\cache",
      pluginsDir: "D:\\PkgStewardLog\\plugins",
      auditLogFilePath: "D:\\PkgStewardLog\\audit.log",
      appInstallDir: "D:\\Coding\\PkgSteward\\apps\\api",
      sourceCheckoutDir: "D:\\Coding\\PkgSteward",
      platform: "win32",
      nodeVersion: "v24.0.0",
    },
    plugins: {
      apiVersion: 1,
      runtimeMode: "sandboxed-web",
      pluginsEnabled: overrides.pluginsEnabled ?? true,
      allowLocalPlugins: true,
      preinstalledAvailable: true,
      pluginsDir: "D:\\PkgStewardLog\\plugins",
      extensionPoints: [],
      discovered: [
        {
          id: "wallpaper-engine",
          name: "Live Wallpaper Engine",
          version: "1.0.0",
          apiVersion: 1,
          format: "pkgsteward.plugin.json",
          entry: { kind: "builtin-wallpaper", file: null },
          description: null,
          author: null,
          homepage: null,
          capabilities: ["live-wallpaper"],
          minAppVersion: null,
          manifestPath: "builtin://wallpaper-engine",
          source: "local",
          preinstalled: true,
          removable: true,
          origin: { kind: "preinstalled", sourceUrl: null, installedAt: null },
          enabled: entries["wallpaper-engine"]?.enabled ?? true,
          config: { ...(entries["wallpaper-engine"]?.config ?? {}) },
          settingsSchema: [],
        },
      ],
      invalid: [],
    },
  }
}

function createFakeServerHarness(initialSnap = makeSnapshot()) {
  let serverSnap = initialSnap
  const sentPatches = []
  const syncedCookies = []
  const states = []
  const settledReasons = []
  const errors = []

  const applyToServer = (patch) => {
    const merged = applyOptimisticPreferencesToSnapshot(
      serverSnap,
      serverSnap.document.appearance,
      serverSnap.document.behavior,
      patch
    )
    serverSnap = merged.snapshot
    return serverSnap
  }

  return {
    sentPatches,
    syncedCookies,
    states,
    settledReasons,
    errors,
    applyToServer,
    getServerSnapshot: () => serverSnap,
    createHarnessOptions(customSendPatch) {
      return {
        initialAppearance: initialSnap.document.appearance,
        initialBehavior: initialSnap.document.behavior,
        initialSnapshot: initialSnap,
        sendPatch:
          customSendPatch ??
          (async (patch) => {
            sentPatches.push(structuredClone(patch))
            return applyToServer(patch)
          }),
        syncAppearanceCookie: async (prefs) => {
          syncedCookies.push(structuredClone(prefs))
        },
        onStateChange: (state) => {
          states.push(structuredClone(state))
        },
        onSettled: () => {
          settledReasons.push("settings")
        },
        onError: (err) => {
          errors.push(err)
        },
      }
    },
  }
}

test("Case 1: adjusting Liquid Glass then choosing Text Color preserves all Liquid Glass values synchronously, in outbound PATCH, and after settle", async () => {
  const harness = createFakeServerHarness()
  const coordinator = createPreferencesCoordinator(harness.createHarnessOptions())

  const p1 = coordinator.scheduleUpdate(
    {
      appearance: {
        surfaceStyle: "liquid-glass",
        surfaceOpacity: 48,
        surfaceBlurPx: 30,
        surfaceSaturation: 205,
        surfaceSpecularBorder: false,
      },
    },
    { debounceMs: 120 }
  )
  const p2 = coordinator.scheduleUpdate({
    appearance: {
      textReadabilityMode: "custom",
      textColorMode: "custom",
      textCustomColor: "#22d3ee",
      textEffectScope: "always",
    },
  })

  const immediate = coordinator.getState()
  assert.equal(immediate.appearance.surfaceStyle, "liquid-glass")
  assert.equal(immediate.appearance.surfaceOpacity, 48)
  assert.equal(immediate.appearance.surfaceBlurPx, 30)
  assert.equal(immediate.appearance.surfaceSaturation, 205)
  assert.equal(immediate.appearance.surfaceSpecularBorder, false)
  assert.equal(immediate.appearance.textReadabilityMode, "custom")
  assert.equal(immediate.appearance.textColorMode, "custom")
  assert.equal(immediate.appearance.textCustomColor, "#22d3ee")
  assert.equal(immediate.appearance.textEffectScope, "always")

  const [snap1, snap2] = await Promise.all([p1, p2])
  assert.ok(snap1)
  assert.ok(snap2)
  assert.equal(harness.sentPatches.length, 1)
  assert.deepEqual(harness.sentPatches[0].appearance, {
    surfaceStyle: "liquid-glass",
    surfaceOpacity: 48,
    surfaceBlurPx: 30,
    surfaceSaturation: 205,
    surfaceSpecularBorder: false,
    textReadabilityMode: "custom",
    textColorMode: "custom",
    textCustomColor: "#22d3ee",
    textEffectScope: "always",
  })

  const settled = coordinator.getState().appearance
  assert.equal(settled.surfaceStyle, "liquid-glass")
  assert.equal(settled.surfaceOpacity, 48)
  assert.equal(settled.surfaceBlurPx, 30)
  assert.equal(settled.surfaceSaturation, 205)
  assert.equal(settled.surfaceSpecularBorder, false)
  assert.equal(settled.textColorMode, "custom")
  assert.equal(settled.textCustomColor, "#22d3ee")
  assert.equal(settled.textEffectScope, "always")
  assert.equal(harness.syncedCookies.at(-1)?.surfaceOpacity, 48)
  assert.equal(harness.syncedCookies.at(-1)?.textCustomColor, "#22d3ee")
})

test("Case 2: choosing Text Color then adjusting Liquid Glass opacity preserves custom Text Color", async () => {
  const harness = createFakeServerHarness()
  const coordinator = createPreferencesCoordinator(harness.createHarnessOptions())

  const p1 = coordinator.scheduleUpdate(
    {
      appearance: {
        textReadabilityMode: "custom",
        textColorMode: "custom",
        textCustomColor: "#f59e0b",
        textEffectScope: "always",
      },
    },
    { debounceMs: 120 }
  )
  const p2 = coordinator.scheduleUpdate({
    appearance: {
      surfaceStyle: "liquid-glass",
      surfaceOpacity: 54,
    },
  })

  const immediate = coordinator.getState().appearance
  assert.equal(immediate.textColorMode, "custom")
  assert.equal(immediate.textCustomColor, "#f59e0b")
  assert.equal(immediate.textEffectScope, "always")
  assert.equal(immediate.surfaceStyle, "liquid-glass")
  assert.equal(immediate.surfaceOpacity, 54)

  await Promise.all([p1, p2])
  const settled = coordinator.getState().appearance
  assert.equal(settled.textColorMode, "custom")
  assert.equal(settled.textCustomColor, "#f59e0b")
  assert.equal(settled.surfaceStyle, "liquid-glass")
  assert.equal(settled.surfaceOpacity, 54)
  assert.equal(harness.syncedCookies.at(-1)?.textCustomColor, "#f59e0b")
  assert.equal(harness.syncedCookies.at(-1)?.surfaceOpacity, 54)
})

test("Case 3: in-flight PATCH resolution never snaps optimistic newer edits back to older server snapshot", async () => {
  const initial = makeSnapshot({
    appearance: {
      surfaceStyle: "liquid-glass",
      surfaceOpacity: 68,
      surfaceBlurPx: 24,
      textColorMode: "theme",
    },
  })
  const harness = createFakeServerHarness(initial)

  const resolvers = []
  let serverState = initial
  const coordinator = createPreferencesCoordinator(
    harness.createHarnessOptions((patch) => {
      harness.sentPatches.push(structuredClone(patch))
      serverState = applyOptimisticPreferencesToSnapshot(
        serverState,
        serverState.document.appearance,
        serverState.document.behavior,
        patch
      ).snapshot
      const snapshotCopy = structuredClone(serverState)
      return new Promise((resolve) => {
        resolvers.push(() => resolve(snapshotCopy))
      })
    })
  )

  const p1 = coordinator.scheduleUpdate({ appearance: { surfaceOpacity: 46 } })
  assert.equal(harness.sentPatches.length, 1)

  const p2 = coordinator.scheduleUpdate({ appearance: { textColorMode: "light" } })
  const p3 = coordinator.scheduleUpdate({ appearance: { surfaceBlurPx: 32 } })

  // Resolve PATCH #1 (whose snapshot still has textColorMode: "theme" and surfaceBlurPx: 24)
  resolvers[0]()
  await p1

  // Optimistic state must still retain #2 and #3!
  const mid = coordinator.getState().appearance
  assert.equal(mid.surfaceOpacity, 46)
  assert.equal(mid.textColorMode, "light")
  assert.equal(mid.surfaceBlurPx, 32)

  // Flush microtasks/trailing coalesced PATCH #2+#3
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(harness.sentPatches.length, 2)
  assert.deepEqual(harness.sentPatches[1].appearance, {
    textColorMode: "light",
    surfaceBlurPx: 32,
  })

  resolvers[1]()
  await Promise.all([p2, p3])

  const finalAppearance = coordinator.getState().appearance
  assert.equal(finalAppearance.surfaceOpacity, 46)
  assert.equal(finalAppearance.textColorMode, "light")
  assert.equal(finalAppearance.surfaceBlurPx, 32)
})

test("Case 4: initial applyHydratedSnapshot does not clobber user edits made before initial GET resolves", async () => {
  const blankInitial = makeSnapshot()
  const harness = createFakeServerHarness(blankInitial)
  const coordinator = createPreferencesCoordinator({
    ...harness.createHarnessOptions(),
    initialSnapshot: null,
  })

  const p1 = coordinator.scheduleUpdate({
    appearance: {
      surfaceStyle: "crystal",
      surfaceOpacity: 52,
    },
  })
  await p1

  const serverGet = makeSnapshot({
    appearance: {
      surfaceStyle: "solid",
      surfaceOpacity: 100,
    },
  })
  coordinator.applyHydratedSnapshot(serverGet)

  const state = coordinator.getState()
  assert.equal(state.appearance.surfaceStyle, "crystal")
  assert.equal(state.appearance.surfaceOpacity, 52)
  assert.ok(state.snapshot !== null)
})

test("Case 5: rapid plugins.entries patches deep-merge config optimistically and in coalesced PATCH", async () => {
  const initial = makeSnapshot()
  const harness = createFakeServerHarness(initial)
  const coordinator = createPreferencesCoordinator(harness.createHarnessOptions())

  const p1 = coordinator.scheduleUpdate(
    {
      plugins: {
        enabled: true,
        entries: {
          "wallpaper-engine": {
            enabled: true,
            source: "builtin",
            config: {
              mode: "aurora",
              blurPx: 8,
            },
          },
        },
      },
    },
    { debounceMs: 120 }
  )

  const p2 = coordinator.scheduleUpdate({
    plugins: {
      enabled: true,
      entries: {
        "wallpaper-engine": {
          enabled: true,
          source: "builtin",
          config: {
            blurPx: 16,
            surfaceOpacity: 75,
          },
        },
      },
    },
  })

  const midConfig = coordinator.getState().snapshot?.document.plugins.entries["wallpaper-engine"]?.config
  const midDiscovered = coordinator
    .getState()
    .snapshot?.plugins.discovered.find((p) => p.id === "wallpaper-engine")?.config
  assert.equal(midConfig?.mode, "aurora")
  assert.equal(midConfig?.blurPx, 16)
  assert.equal(midConfig?.surfaceOpacity, 75)
  assert.equal(midDiscovered?.mode, "aurora")
  assert.equal(midDiscovered?.blurPx, 16)

  await Promise.all([p1, p2])
  assert.equal(harness.sentPatches.length, 1)
  assert.deepEqual(harness.sentPatches[0].plugins?.entries?.["wallpaper-engine"]?.config, {
    mode: "aurora",
    blurPx: 16,
    surfaceOpacity: 75,
  })
})

test("Case 6: flush sends debounced patch immediately and failed PATCH rolls back cleanly", async () => {
  const initial = makeSnapshot({
    appearance: { surfaceOpacity: 80 },
    behavior: { locale: "vi" },
  })
  const harness = createFakeServerHarness(initial)
  const coordinator = createPreferencesCoordinator(
    harness.createHarnessOptions(async () => {
      throw new Error("NETWORK_DOWN")
    })
  )

  const p = coordinator.scheduleUpdate(
    {
      appearance: { surfaceOpacity: 42 },
      behavior: { locale: "en" },
    },
    { debounceMs: 5000 }
  )
  assert.equal(coordinator.getState().appearance.surfaceOpacity, 42)
  assert.equal(coordinator.getState().behavior.locale, "en")

  const flushed = await coordinator.flush()
  const resolved = await p
  assert.equal(flushed, null)
  assert.equal(resolved, null)
  assert.equal(coordinator.getState().appearance.surfaceOpacity, 80)
  assert.equal(coordinator.getState().behavior.locale, "vi")
  assert.equal(harness.errors.length, 1)

  const merged = mergePreferencesPatch(
    { appearance: { surfaceOpacity: 40 } },
    { appearance: { textCustomColor: "#ffffff" } }
  )
  assert.deepEqual(merged, {
    appearance: { surfaceOpacity: 40, textCustomColor: "#ffffff" },
  })
})

test("Case 7: serialized locale sync rolls back in strict order and reports revertedLocale", async () => {
  const initial = makeSnapshot({ behavior: { locale: "vi" } })
  const localeWrites = []
  const rollbacks = []
  let resolveForwardLocale
  let rejectPatch

  const coordinator = createPreferencesCoordinator({
    initialAppearance: initial.document.appearance,
    initialBehavior: initial.document.behavior,
    initialSnapshot: initial,
    sendPatch: () =>
      new Promise((_, reject) => {
        rejectPatch = reject
      }),
    syncLocaleCookie: async (locale) => {
      if (locale === "en") {
        await new Promise((r) => {
          resolveForwardLocale = r
        })
      }
      localeWrites.push(locale)
    },
    onError: (info) => {
      rollbacks.push(info)
    },
  })

  const p = coordinator.scheduleUpdate({ behavior: { locale: "en" } })
  // Fail PATCH while forward syncLocaleCookie("en") is still in flight
  rejectPatch(new Error("OFFLINE"))
  await p

  assert.equal(rollbacks.length, 1)
  assert.equal(rollbacks[0].previousLocale, "vi")
  assert.equal(rollbacks[0].revertedLocale, true)

  resolveForwardLocale()
  await new Promise((r) => setTimeout(r, 0))
  assert.deepEqual(localeWrites, ["en", "vi"])
})

test("Case 8: overlapping cookie sync recovers after throw, mount skips redundant cookie write, authoritative snapshot keeps pending patch, and dispose resolves waiters", async () => {
  const initial = makeSnapshot()
  const synced = []
  let throwFirst = true
  let releaseFirstCookie

  const coordinator = createPreferencesCoordinator({
    initialAppearance: initial.document.appearance,
    initialBehavior: initial.document.behavior,
    initialSnapshot: null,
    sendPatch: async (patch) =>
      applyOptimisticPreferencesToSnapshot(
        initial,
        initial.document.appearance,
        initial.document.behavior,
        patch
      ).snapshot,
    syncAppearanceCookie: async (prefs) => {
      if (throwFirst) {
        throwFirst = false
        await new Promise((r) => {
          releaseFirstCookie = r
        })
        throw new Error("TRANSIENT_COOKIE_ERROR")
      }
      synced.push(prefs.surfaceOpacity)
    },
  })

  // Initial mount snapshot identical to initialAppearance should not invoke syncAppearanceCookie
  coordinator.applyHydratedSnapshot(initial)
  assert.equal(synced.length, 0)

  // Overlapping cookie syncs: first throws while second (49%) was queued -> second must still flush!
  await coordinator.scheduleUpdate({ appearance: { surfaceOpacity: 77 } })
  await coordinator.scheduleUpdate({ appearance: { surfaceOpacity: 49 } })
  releaseFirstCookie()
  await new Promise((r) => setTimeout(r, 0))
  assert.deepEqual(synced, [49])

  // Authoritative snapshot preserves still-pending debounced patch
  const debounced = coordinator.scheduleUpdate({ appearance: { surfaceBlurPx: 33 } }, { debounceMs: 500 })
  coordinator.applyAuthoritativeSnapshot(makeSnapshot({ appearance: { surfaceOpacity: 60 } }))
  assert.equal(coordinator.getState().appearance.surfaceOpacity, 60)
  assert.equal(coordinator.getState().appearance.surfaceBlurPx, 33)

  // dispose clears pending debounce and resolves pending waiter with null cleanly
  coordinator.dispose()
  const disposedResult = await debounced
  assert.equal(disposedResult, null)
})

test("Case 9: deferReactState streams synchronous live appearance previews without React state spam, flushes cleanly, and preserves cross-control Liquid Glass edits (#372)", async () => {
  const harness = createFakeServerHarness(
    makeSnapshot({
      appearance: {
        surfaceStyle: "liquid-glass",
        surfaceOpacity: 68,
        textReadabilityMode: "custom",
        textColorMode: "custom",
        textCustomColor: "#111111",
      },
    })
  )
  const livePreviews = []
  const baseOptions = harness.createHarnessOptions()
  const coordinator = createPreferencesCoordinator({
    ...baseOptions,
    onLiveAppearancePreview: (prefs) => {
      livePreviews.push(prefs.textCustomColor)
    },
  })

  const colors = Array.from({ length: 50 }, (_, i) => `#${(0x100000 + i).toString(16).padStart(6, "0")}`)
  const waiters = colors.map((hex) =>
    coordinator.scheduleUpdate(
      { appearance: { textCustomColor: hex } },
      { debounceMs: 300, deferReactState: true }
    )
  )

  // Live preview + synchronous getState track all 50 updates with ZERO full React state emissions yet
  assert.equal(livePreviews.length, 50)
  assert.equal(livePreviews.at(-1), colors.at(-1))
  assert.equal(harness.states.length, 0)
  assert.equal(harness.sentPatches.length, 0)
  assert.equal(coordinator.getState().appearance.textCustomColor, colors.at(-1))

  // Cross-control (#372): immediately switch to Liquid Glass edit before debounce settles
  const glassWaiter = coordinator.scheduleUpdate(
    { appearance: { surfaceOpacity: 44, surfaceBlurPx: 30 } },
    { debounceMs: 0 }
  )

  const immediate = coordinator.getState().appearance
  assert.equal(immediate.textCustomColor, colors.at(-1))
  assert.equal(immediate.surfaceOpacity, 44)
  assert.equal(immediate.surfaceBlurPx, 30)

  const settled = await Promise.all([...waiters, glassWaiter])
  assert.ok(settled.at(-1))
  assert.equal(harness.sentPatches.length, 1)
  assert.equal(harness.sentPatches[0].appearance?.textCustomColor, colors.at(-1))
  assert.equal(harness.sentPatches[0].appearance?.surfaceOpacity, 44)
  assert.equal(harness.sentPatches[0].appearance?.surfaceBlurPx, 30)
  assert.equal(coordinator.getState().appearance.textCustomColor, colors.at(-1))
  assert.equal(coordinator.getState().appearance.surfaceOpacity, 44)

  // Deferred drag followed by explicit flush emits state once and sends 1 PATCH
  harness.states.length = 0
  harness.sentPatches.length = 0
  livePreviews.length = 0
  const dragP = coordinator.scheduleUpdate(
    { appearance: { textCustomColor: "#22d3ee" } },
    { debounceMs: 5000, deferReactState: true }
  )
  assert.equal(harness.states.length, 0)
  assert.equal(livePreviews.at(-1), "#22d3ee")
  await coordinator.flush()
  await dragP
  assert.equal(harness.sentPatches.length, 1)
  assert.ok(harness.states.length >= 1)
  assert.equal(coordinator.getState().appearance.textCustomColor, "#22d3ee")
})

test("Case 10: rollback after deferred drag error restores confirmed appearance and notifies listeners", async () => {
  const initial = makeSnapshot({
    appearance: {
      surfaceStyle: "liquid-glass",
      textReadabilityMode: "custom",
      textColorMode: "custom",
      textCustomColor: "#112233",
    },
  })
  const errors = []
  const states = []
  const coordinator = createPreferencesCoordinator({
    initialAppearance: initial.document.appearance,
    initialBehavior: initial.document.behavior,
    initialSnapshot: initial,
    sendPatch: async () => {
      throw new Error("PATCH_FAILED")
    },
    onStateChange: (state) => {
      states.push(structuredClone(state))
    },
    onError: (info) => {
      errors.push(info)
    },
  })

  const dragP = coordinator.scheduleUpdate(
    { appearance: { textCustomColor: "#ff0055" } },
    { debounceMs: 5000, deferReactState: true }
  )
  assert.equal(states.length, 0)
  assert.equal(coordinator.getState().appearance.textCustomColor, "#ff0055")

  await coordinator.flush()
  assert.equal(await dragP, null)
  assert.equal(errors.length, 1)
  assert.equal(coordinator.getState().appearance.textCustomColor, "#112233")
  assert.equal(states.at(-1)?.appearance.textCustomColor, "#112233")
})

test("Case 11: failed locale PATCH reverts behavior.locale and syncs locale cookie back to confirmed locale", async () => {
  const initial = makeSnapshot({
    behavior: {
      locale: "vi",
    },
  })
  const syncedLocales = []
  const errors = []
  const coordinator = createPreferencesCoordinator({
    initialAppearance: initial.document.appearance,
    initialBehavior: initial.document.behavior,
    initialSnapshot: initial,
    sendPatch: async () => {
      throw new Error("BACKEND_UNAVAILABLE")
    },
    syncLocaleCookie: async (locale) => {
      syncedLocales.push(locale)
    },
    onError: (info) => {
      errors.push(info)
    },
  })

  const result = await coordinator.scheduleUpdate({ behavior: { locale: "en" } })
  assert.equal(result, null)
  assert.equal(coordinator.getState().behavior.locale, "vi")
  assert.deepEqual(syncedLocales, ["en", "vi"])
  assert.equal(errors.length, 1)
  assert.equal(errors[0]?.previousLocale, "vi")
  assert.equal(errors[0]?.revertedLocale, true)
})
