import { test } from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { stripTypeScriptTypes } from "node:module"
import { ApiError } from "../response.ts"
import { refreshBrowserProject, verifyBrowserScan } from "./scan-browser.ts"

// Dữ liệu TEST trong file này không phải yêu cầu nghiệp vụ.
const projectPath = "D:\\TEST\\Tiếng Việt #&+\\app"
const envelope = (data, statusCode = 200) => ({ statusCode, message: "OK", data })

test("refreshBrowserProject posts JSON { path } to /api/scans/refresh-project with no-store and signal", async (t) => {
  const payload = {
    path: projectPath,
    status: "updated",
    driftReason: null,
    project: null,
    scanId: "TEST-scan-1",
  }
  const controller = new AbortController()
  let captured = null
  t.mock.method(globalThis, "fetch", async (url, init) => {
    captured = { url, init }
    return Response.json(envelope(payload), { status: 200 })
  })

  const result = await refreshBrowserProject(projectPath, controller.signal)
  assert.deepEqual(result, payload)
  assert.equal(captured.url, "/api/scans/refresh-project")
  assert.equal(captured.init.method, "POST")
  assert.equal(captured.init.cache, "no-store")
  assert.equal(new Headers(captured.init.headers).get("Content-Type"), "application/json")
  assert.deepEqual(JSON.parse(captured.init.body), { path: projectPath })
  assert.equal(captured.init.signal.aborted, false)
  controller.abort()
  assert.equal(captured.init.signal.aborted, true)
})

test("verifyBrowserScan posts to /api/scans/verify with no-store, no body and signal", async (t) => {
  const payload = {
    scanId: "TEST-scan-1",
    verifiedAt: "2026-12-02T05:00:00.000Z",
    checkedCount: 3,
    drifted: [{ path: projectPath, status: "missing_dir" }],
  }
  const controller = new AbortController()
  let captured = null
  t.mock.method(globalThis, "fetch", async (url, init) => {
    captured = { url, init }
    return Response.json(envelope(payload), { status: 200 })
  })

  const result = await verifyBrowserScan(controller.signal)
  assert.deepEqual(result, payload)
  assert.equal(captured.url, "/api/scans/verify")
  assert.equal(captured.init.method, "POST")
  assert.equal(captured.init.cache, "no-store")
  assert.equal(captured.init.body, undefined)
  assert.equal(captured.init.signal.aborted, false)
  controller.abort()
  assert.equal(captured.init.signal.aborted, true)
})

test("browser refresh and verify preserve API errors and handle offline/invalid/abort", async (t) => {
  for (const call of [
    (signal) => refreshBrowserProject(projectPath, signal),
    (signal) => verifyBrowserScan(signal),
  ]) {
    t.mock.method(globalThis, "fetch", async () => Response.json({
      statusCode: 404,
      message: "No cached scan",
      code: "NOT_FOUND",
    }, { status: 404 }))
    await assert.rejects(call(), (err) => err instanceof ApiError && err.statusCode === 404 && err.code === "NOT_FOUND")

    t.mock.method(globalThis, "fetch", async () => {
      throw new TypeError("TEST offline")
    })
    await assert.rejects(call(), { statusCode: 503, code: "BACKEND_UNAVAILABLE" })

    t.mock.method(globalThis, "fetch", async () => new Response("<html>bad</html>"))
    await assert.rejects(call(), { statusCode: 502, code: "INVALID_RESPONSE" })

    const controller = new AbortController()
    controller.abort()
    t.mock.method(globalThis, "fetch", async (_url, init) => init.signal.throwIfAborted())
    await assert.rejects(call(controller.signal), { name: "AbortError" })
  }
})

const local = (path) => JSON.stringify(new URL(path, import.meta.url).href)
const asModule = (source) => `data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(source)).toString("base64")}`

async function loadScanRoute(relative) {
  const client = (await readFile(new URL("../client.ts", import.meta.url), "utf8"))
    .replace('import "server-only"', "")
    .replace('"./request.ts"', local("../request.ts"))
    .replace('"./response.ts"', local("../response.ts"))
  const scans = (await readFile(new URL("./scans.ts", import.meta.url), "utf8"))
    .replace('import "server-only"', "")
    .replace('"@/lib/api/client"', JSON.stringify(asModule(client)))
    .replace('"@/lib/api/response"', local("../response.ts"))
    .replace('"@/lib/api/scans/scan-paths"', local("./scan-paths.ts"))
  const route = (await readFile(new URL(`../../../app/api/scans/${relative}route.ts`, import.meta.url), "utf8"))
    .replace('"@/lib/api/scans/scans"', JSON.stringify(asModule(scans)))
    .replace('"@/lib/api/response"', local("../response.ts"))
    .replace('"@/lib/api/route-response"', local("../route-response.ts"))
  return import(asModule(route))
}

test("refresh-project route validates path, forwards JSON and signal, and maps errors", async (t) => {
  const { POST } = await loadScanRoute("refresh-project/")

  const fetchMock = t.mock.method(globalThis, "fetch", async () => assert.fail("malformed request must not reach BE"))
  for (const badBody of ["{", "null", "[]", '"str"', JSON.stringify({}), JSON.stringify({ path: "" }), JSON.stringify({ path: "   " }), JSON.stringify({ path: 123 })]) {
    const res = await POST(new Request("http://localhost/api/scans/refresh-project", {
      method: "POST",
      body: badBody,
    }))
    assert.equal(res.status, 400, badBody)
    assert.equal(res.headers.get("Cache-Control"), "no-store")
    const json = await res.json()
    assert.equal(json.code, "VALIDATION_ERROR")
    assert.equal(json.path, "/api/scans/refresh-project")
  }
  assert.equal(fetchMock.mock.callCount(), 0)

  const expected = { path: projectPath, status: "unchanged", driftReason: null, project: null, scanId: "TEST-scan" }
  const calls = []
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, init })
    return Response.json(envelope(expected, 200), { status: 200 })
  })
  const controller = new AbortController()
  const ok = await POST(new Request("http://localhost/api/scans/refresh-project", {
    method: "POST",
    body: JSON.stringify({ path: projectPath }),
    signal: controller.signal,
  }))
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get("Cache-Control"), "no-store")
  assert.deepEqual(await ok.json(), envelope(expected, 200))
  assert.equal(new URL(calls[0].url).pathname.endsWith("/scans/refresh-project"), true)
  assert.equal(calls[0].init.method, "POST")
  assert.deepEqual(JSON.parse(calls[0].init.body), { path: projectPath })
  assert.equal(calls[0].init.signal.aborted, false)
  controller.abort()
  assert.equal(calls[0].init.signal.aborted, true)

  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("TEST offline")
  })
  const offline = await POST(new Request("http://localhost/api/scans/refresh-project", {
    method: "POST",
    body: JSON.stringify({ path: projectPath }),
  }))
  assert.equal(offline.status, 503)
  assert.equal((await offline.json()).code, "BACKEND_UNAVAILABLE")
})

test("verify route forwards POST, no-store, signal, and preserves status/errors", async (t) => {
  const { POST } = await loadScanRoute("verify/")
  const expected = { scanId: "TEST-scan", verifiedAt: "2026-12-02T05:00:00.000Z", checkedCount: 1, drifted: [] }
  const calls = []
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, init })
    return Response.json(envelope(expected, 200), { status: 200 })
  })
  const controller = new AbortController()
  const ok = await POST(new Request("http://localhost/api/scans/verify", {
    method: "POST",
    signal: controller.signal,
  }))
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get("Cache-Control"), "no-store")
  assert.deepEqual(await ok.json(), envelope(expected, 200))
  assert.equal(new URL(calls[0].url).pathname.endsWith("/scans/verify"), true)
  assert.equal(calls[0].init.method, "POST")
  assert.equal(calls[0].init.signal.aborted, false)
  controller.abort()
  assert.equal(calls[0].init.signal.aborted, true)

  t.mock.method(globalThis, "fetch", async () => Response.json({
    statusCode: 404,
    message: "No scan",
    code: "NOT_FOUND",
  }, { status: 404 }))
  const notFound = await POST(new Request("http://localhost/api/scans/verify", { method: "POST" }))
  assert.equal(notFound.status, 404)
  assert.equal(notFound.headers.get("Cache-Control"), "no-store")
  assert.equal((await notFound.json()).code, "NOT_FOUND")
})
