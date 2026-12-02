import { test } from "node:test"
import assert from "node:assert/strict"
import {
  inferMediaKindFromUrl,
  normalizeWallpaperMediaUrl,
  resolveActiveWallpaper,
  resolvedWallpaperEquals,
  resolveWallpaperMediaSource,
} from "./wallpaper-presets.ts"

function makeSnapshot(overrides = {}) {
  return {
    document: {
      schemaVersion: 1,
      runtime: { scanRootPaths: "*", maxScanDepth: 0, scanTimeoutMs: null, npmCommandTimeoutMs: null },
      server: {
        mode: "development",
        host: "127.0.0.1",
        port: 24681,
        globalPrefix: "api",
        version: "1",
        listOriginCors: "http://localhost:24680",
        exportSwaggerApiJson: true,
      },
      appearance: {
        themeMode: "system",
        themePreset: "default",
        fontFamily: "inter",
        monoFontFamily: "geist-mono",
        fontScale: 100,
        lineHeight: "normal",
        radius: "default",
        density: "comfortable",
        contentWidth: "standard",
        navigationLayout: "topbar",
        sidebarCollapsed: false,
        reducedMotion: "system",
        highContrastBorders: false,
        showBreadcrumbs: true,
        surfaceStyle: "solid",
        surfaceOpacity: 100,
        surfaceBlurPx: 0,
        surfaceSaturation: 100,
        surfaceSpecularBorder: false,
        textReadabilityMode: "auto",
        textColorMode: "theme",
        textCustomColor: null,
        textShadowStrength: "auto",
        textShadowBlurPx: 8,
        textShadowOpacity: 78,
        textOutlineWidthPx: 0,
        textBoostMuted: true,
        textEffectScope: "wallpaper-only",
      },
      behavior: {
        locale: "vi",
        defaultConsoleShell: "powershell",
        defaultPageSize: 25,
        paginationEnabled: true,
        showPageSizeSelector: true,
        scrollToTopOnPageChange: true,
        autoRefreshOnFocus: true,
        confirmBeforeNavigation: true,
        dateFormat: "relative",
        showDesignSystemInNav: false,
        advancedMode: false,
      },
      plugins: {
        enabled: true,
        directory: null,
        allowLocalPlugins: true,
        trustedRegistries: [],
        removedPreinstalled: [],
        entries: {
          "wallpaper-engine": {
            enabled: true,
            source: "builtin",
            config: { mode: "aurora", blurPx: 120, dimOpacity: -5, surfaceOpacity: 10, speed: 999 },
          },
        },
        ...(overrides.plugins ?? {}),
      },
      desktop: {},
    },
    plugins: {
      apiVersion: 1,
      runtimeMode: "sandboxed-web",
      pluginsEnabled: true,
      allowLocalPlugins: true,
      preinstalledAvailable: false,
      pluginsDir: "plugins",
      extensionPoints: [],
      discovered: overrides.discovered ?? [
        {
          id: "wallpaper-engine",
          name: "Live Wallpaper Engine",
          version: "1.0.0",
          apiVersion: 1,
          format: "manifest.json",
          entry: { kind: "builtin-wallpaper", file: null },
          description: null,
          author: "PkgSteward",
          homepage: null,
          capabilities: ["live-wallpaper"],
          minAppVersion: null,
          manifestPath: "manifest.json",
          source: "local",
          preinstalled: true,
          removable: true,
          origin: { kind: "preinstalled", sourceUrl: null, installedAt: null },
          enabled: true,
          config: { mode: "off" },
          settingsSchema: [],
        },
      ],
      invalid: [],
    },
  }
}

test("resolveActiveWallpaper clamps visual bounds for active built-in preset", () => {
  const res = resolveActiveWallpaper(makeSnapshot())
  assert.equal(res.active, true)
  if (res.active) {
    assert.equal(res.kind, "builtin-canvas")
    assert.equal(res.builtinPreset, "aurora")
    assert.equal(res.blurPx, 32)
    assert.equal(res.dimOpacity, 0)
    assert.equal(res.surfaceOpacity, 45)
    assert.equal(res.speed, 250)
  }
})

test("resolveActiveWallpaper returns inactive when wallpaper-engine is uninstalled or plugins disabled", () => {
  assert.deepEqual(resolveActiveWallpaper(makeSnapshot({ discovered: [] })), { active: false })
  assert.deepEqual(resolveActiveWallpaper(makeSnapshot({ plugins: { enabled: false } })), { active: false })
})

test("resolveActiveWallpaper switches cleanly between local upload and external URL via mediaSource", () => {
  const urlSelected = makeSnapshot()
  urlSelected.document.plugins.entries["wallpaper-engine"] = {
    enabled: true,
    source: "builtin",
    config: {
      mode: "image",
      mediaSource: "url",
      mediaAsset: "media/local-wall.png",
      mediaUrl: "https://cdn.example.com/photo.jpg?size=large",
    },
  }
  const urlRes = resolveActiveWallpaper(urlSelected)
  assert.equal(urlRes.active, true)
  if (urlRes.active) {
    assert.equal(urlRes.kind, "image")
    assert.equal(urlRes.mediaSource, "url")
    assert.equal(urlRes.mediaUrl, "https://cdn.example.com/photo.jpg?size=large")
  }

  const localSelected = makeSnapshot()
  localSelected.document.plugins.entries["wallpaper-engine"] = {
    enabled: true,
    source: "builtin",
    config: {
      mode: "video",
      mediaSource: "local",
      mediaAsset: "media/wall.mp4",
      mediaUrl: "https://cdn.example.com/photo.jpg",
    },
  }
  const localRes = resolveActiveWallpaper(localSelected)
  assert.equal(localRes.active, true)
  if (localRes.active) {
    assert.equal(localRes.kind, "video")
    assert.equal(localRes.mediaSource, "local")
    assert.equal(
      localRes.mediaUrl,
      "/api/settings/plugins/wallpaper-engine/assets/media/wall.mp4"
    )
  }
})

test("normalizeWallpaperMediaUrl unwraps Google /imgres links and inferMediaKindFromUrl handles query strings", () => {
  assert.equal(
    normalizeWallpaperMediaUrl(
      "https://www.google.com/imgres?imgurl=https%3A%2F%2Fimages.example.com%2Fsky.jpg&tbnid=123"
    ),
    "https://images.example.com/sky.jpg"
  )
  assert.equal(inferMediaKindFromUrl("https://cdn.example.com/loop.mp4?token=abc"), "video")
  assert.equal(inferMediaKindFromUrl("https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9Gc"), "image")
  assert.equal(resolveWallpaperMediaSource({ mediaUrl: "https://example.com/a.jpg" }), "url")
})

test("resolveActiveWallpaper prioritizes enabled external web-sandbox wallpaper plugin", () => {
  const base = makeSnapshot()
  base.plugins.discovered.push({
    id: "cyber-rain",
    name: "Cyber Rain",
    version: "1.0.0",
    apiVersion: 1,
    format: "project.json",
    entry: { kind: "web-sandbox", file: "index.html" },
    description: null,
    author: null,
    homepage: null,
    capabilities: ["live-wallpaper"],
    minAppVersion: null,
    manifestPath: "project.json",
    source: "local",
    preinstalled: false,
    removable: true,
    origin: { kind: "file", sourceUrl: null, installedAt: null },
    enabled: true,
    config: {},
    settingsSchema: [],
  })
  base.document.plugins.entries["cyber-rain"] = { enabled: true, source: "local", config: { rain: 2 } }
  const res = resolveActiveWallpaper(base)
  assert.equal(res.active, true)
  if (res.active) {
    assert.equal(res.kind, "sandbox-html")
    assert.equal(res.sourcePluginId, "cyber-rain")
  }
})

test("resolveActiveWallpaper defaults blurPx to 0 when omitted across image/video/canvas/external plugins while preserving explicit blurPx", () => {
  const imageSnap = makeSnapshot()
  imageSnap.document.plugins.entries["wallpaper-engine"] = {
    enabled: true,
    source: "builtin",
    config: { mode: "image", mediaSource: "local", mediaAsset: "assets/bg.png" },
  }
  const imageRes = resolveActiveWallpaper(imageSnap)
  assert.equal(imageRes.active, true)
  if (imageRes.active) assert.equal(imageRes.blurPx, 0)

  const videoSnap = makeSnapshot()
  videoSnap.document.plugins.entries["wallpaper-engine"] = {
    enabled: true,
    source: "builtin",
    config: { mode: "video", mediaSource: "url", mediaUrl: "https://cdn.example.com/loop.mp4" },
  }
  const videoRes = resolveActiveWallpaper(videoSnap)
  assert.equal(videoRes.active, true)
  if (videoRes.active) assert.equal(videoRes.blurPx, 0)

  const canvasSnap = makeSnapshot()
  canvasSnap.document.plugins.entries["wallpaper-engine"] = {
    enabled: true,
    source: "builtin",
    config: { mode: "waves" },
  }
  const canvasRes = resolveActiveWallpaper(canvasSnap)
  assert.equal(canvasRes.active, true)
  if (canvasRes.active) assert.equal(canvasRes.blurPx, 0)

  const explicitSnap = makeSnapshot()
  explicitSnap.document.plugins.entries["wallpaper-engine"] = {
    enabled: true,
    source: "builtin",
    config: { mode: "image", mediaSource: "local", mediaAsset: "assets/bg.png", blurPx: 12 },
  }
  const explicitRes = resolveActiveWallpaper(explicitSnap)
  assert.equal(explicitRes.active, true)
  if (explicitRes.active) assert.equal(explicitRes.blurPx, 12)
})

test("resolvedWallpaperEquals compares active/inactive state, scalar fields, and pluginConfig entries", () => {
  assert.equal(resolvedWallpaperEquals({ active: false }, { active: false }), true)

  const snapA = makeSnapshot()
  snapA.document.plugins.entries["wallpaper-engine"].config = {
    mode: "aurora",
    blurPx: 0,
    dimOpacity: 20,
    surfaceOpacity: 86,
    speed: 100,
    pauseWhenHidden: true,
  }
  const a = resolveActiveWallpaper(snapA)
  const b = resolveActiveWallpaper(snapA)
  assert.equal(resolvedWallpaperEquals(a, b), true)
  assert.equal(resolvedWallpaperEquals(a, { active: false }), false)

  const snapChanged = makeSnapshot()
  snapChanged.document.plugins.entries["wallpaper-engine"].config = {
    mode: "aurora",
    blurPx: 4,
    dimOpacity: 20,
    surfaceOpacity: 86,
    speed: 100,
    pauseWhenHidden: true,
  }
  assert.equal(resolvedWallpaperEquals(a, resolveActiveWallpaper(snapChanged)), false)
})
