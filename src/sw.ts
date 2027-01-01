
/// <reference lib="webworker" />
import { buildBridgeSource } from './services/preview/bridgeSource.js'

declare const self: ServiceWorkerGlobalScope

const DB_NAME = 'gemo-preview-server'
const DB_VERSION = 1
const STORE_FILES = 'files'
const STORE_META = 'meta'
const FILE_KEY_SEP = '\u0000'
const PREFIX = '/__gemo-preview/'

/* ==========================================================================
 * v2.7 — PWA offline shell (order: «تحديث PWA بي اعلي جوده»)
 * --------------------------------------------------------------------------
 * The service worker now does two jobs:
 *   1. The preview server (unchanged behavior) for /__gemo-preview/* URLs.
 *   2. A PWA app-shell: precache the shell (/, icons, manifest) on install,
 *      cache-first for content-hashed /static/* chunks, network-first for
 *      navigations with an offline fallback, and a capped runtime cache.
 *      The /v1/* API is NEVER intercepted (chat, auth, quota stay live-only),
 *      and neither are cross-origin requests or non-GET methods.
 * ========================================================================== */

/**
 * Safe PWA update (v-next): caches are versioned per build, so a waiting
 * worker never overwrites the cache the live page is still using. The new
 * worker is activated only after the page asks for it (user consent, no
 * active stream) — old and new chunks are never mixed during streaming.
 */
const BUILD_ID = typeof __GEMO_BUILD_ID__ !== 'undefined' ? __GEMO_BUILD_ID__ : 'dev'
const SHELL_CACHE = `gemo-shell-${BUILD_ID}`
const RUNTIME_CACHE = `gemo-runtime-${BUILD_ID}`
const CACHE_ALLOWLIST = [SHELL_CACHE, RUNTIME_CACHE]
const OLD_CACHE_PREFIXES = ['gemo-shell-', 'gemo-runtime-', 'gemo-shell-v1', 'gemo-runtime-v1']

/** Capped so a long-lived install cannot grow unbounded across releases.
 *  v2.24 (تحسين نظام الكاش): 200 مدخل بدل 120 — أصول /static/* المحشورة
 *  تبقى أطول بين النشرات فيقل تنزيلها المتكرر. */
const RUNTIME_CACHE_MAX_ENTRIES = 200

const PRECACHE_URLS = [
  '/',
  // v3.8.1 — الأيقونات تُبنى تحت /src/assets/ (vite copy plugin)؛ المسارات الجذرية
  // القديمة لم تكن موجودة فكان الـ SW يخزّن هيكل الصفحة مكان كل أيقونة.
  '/src/assets/appicon-32.png',
  '/src/assets/appicon-192.png',
  '/src/assets/appicon-512.png',
  '/src/assets/appicon-512-maskable.png',
  '/src/assets/apple-touch-icon.png',
  'manifest.webmanifest',
]

const API_PREFIX = '/v1/'
const STATIC_PREFIX = '/static/'
const IMMUTABLE_ROOT_FILES = new Set([
  '/favicon.png',
  '/appicon-192.png',
  '/appicon-512.png',
  '/appicon-512-maskable.png',
  '/apple-touch-icon.png',
  '/manifest.webmanifest',
])

const offlineFallbackPage = (): Response =>
  new Response(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Gemo AI — offline</title><style>
      :root{color-scheme:dark}
      body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#151517;color:#f5f5f4;font:16px/1.7 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}
      main{max-width:520px;padding:32px;text-align:center}
      .cloud{width:64px;height:64px;margin:0 auto 18px;display:block}
      h1{font-size:20px;font-weight:600;margin:0 0 10px}
      p{margin:0 0 22px;color:#a8a8a3;font-size:14px}
      a{display:inline-flex;align-items:center;gap:8px;height:38px;padding:0 18px;border-radius:999px;background:#f5f5f4;color:#151517;font-size:14px;font-weight:600;text-decoration:none}
    </style></head><body><main>
    <svg class="cloud" viewBox="0 0 24 24" fill="none" stroke="#7dd3fc" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4.5v9"/><path d="M12 4.5l3 3"/><path d="M12 4.5l-3 3"/><path d="M4.6 12.6a6.5 6.5 0 0 1 12.3-2.3 4.5 4.5 0 0 1 2.9 7.2H6.7a4.3 4.3 0 0 1-2.1-4.9Z"/></svg>
    <h1>You are offline</h1>
    <p>Gemo AI could not reach the network. Your chats are safe on this device — reconnect and reload to continue.</p>
    <a href="/">Reload</a>
    </main></body></html>`,
    {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    },
  )

/** Keep the runtime cache small: drop the oldest cached entries first. */
const trimRuntimeCache = async (): Promise<void> => {
  const cache = await caches.open(RUNTIME_CACHE)
  const keys = await cache.keys()
  if (keys.length <= RUNTIME_CACHE_MAX_ENTRIES) {
    return
  }
  const overflow = keys.length - RUNTIME_CACHE_MAX_ENTRIES
  // v2.24 — حذف متوازٍ للفائض بدل حلقة تسلسلية تنتظر كل حذف.
  await Promise.all(keys.slice(0, overflow).map((request) => cache.delete(request)))
}

const precacheShell = async (): Promise<void> => {
  const cache = await caches.open(SHELL_CACHE)
  await Promise.all(
    PRECACHE_URLS.map(async (path) => {
      // cache: 'reload' — bypass the HTTP cache so a fresh worker install
      // always stores the deployed bytes, never a stale intermediate copy.
      const request = new Request(new URL(path, self.location.origin).toString(), {
        cache: 'reload',
        credentials: 'same-origin',
      })
      const response = await fetch(request)
      if (response.ok) {
        await cache.put(new URL(path, self.location.origin).toString(), response)
      }
    }),
  )
}

const MIME_BY_EXT: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  cjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  map: 'application/json; charset=utf-8',
  webmanifest: 'application/manifest+json; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  eot: 'application/vnd.ms-fontobject',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  mp4: 'video/mp4',
  webm: 'video/webm',
  wasm: 'application/wasm',
  txt: 'text/plain; charset=utf-8',
  md: 'text/plain; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
}

const mimeOf = (path: string): string => {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
  return MIME_BY_EXT[ext] ?? 'application/octet-stream'
}

const openDb = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE_FILES)) {
        db.createObjectStore(STORE_FILES)
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META)
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })

type PreviewRecord = { content: string | ArrayBuffer; contentType: string }

const idbGet = async <T>(store: string, key: string): Promise<T | undefined> => {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly')
    const request = tx.objectStore(store).get(key)
    request.onsuccess = () => resolve(request.result as T | undefined)
    request.onerror = () => reject(request.error)
  })
}

/** تطبيع مسار مشروع: يمنع الخروج من جذر المشروع (traversal) — lexical فقط */
const normalizeProjectPath = (raw: string): string | null => {
  const segments: string[] = []
  for (const segment of raw.split('/')) {
    if (!segment || segment === '.') {
      continue
    }
    if (segment === '..') {
      if (segments.length === 0) {
        return null // محاولة خروج من جذر المشروع
      }
      segments.pop()
      continue
    }
    segments.push(segment)
  }
  return segments.join('/')
}

const htmlResponse = (status: number, title: string, bodyHtml: string, runId: string): Response => {
  const bridge = buildBridgeSource({ runId })
  const doc = `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${bridge}</head><body><div id="gemo-preview-diagnostic" style="font-family:ui-monospace,monospace;font-size:13px;padding:20px;line-height:1.7">${bodyHtml}</div></body></html>`
  return new Response(doc, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** حقن الجسر في HTML مُقدَّم: بعد <head>، وإلا بعد <html>، وإلا غلاف كامل */
const injectBridge = (html: string, runId: string): string => {
  if (!runId) {
    return html
  }
  const bridge = buildBridgeSource({ runId })
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (match) => `${match}\n${bridge}`)
  }
  if (/<html[^>]*>/i.test(html)) {
    return html.replace(/<html[^>]*>/i, (match) => `${match}<head>${bridge}</head>`)
  }
  return `<!doctype html><html><head><meta charset="utf-8">${bridge}</head><body>${html}</body></html>`
}

type PreviewMeta = { entry: string; version: number; publishedAt: number }

const handlePreviewRequest = async (url: URL): Promise<Response> => {
  const runId = url.searchParams.get('gemoRun') ?? ''
  // rest = "<projectId>/<path>"
  const rest = url.pathname.slice(PREFIX.length)
  const firstSlash = rest.indexOf('/')
  if (firstSlash <= 0) {
    return htmlResponse(400, 'Gemo preview — bad request', 'Malformed preview URL (missing project id or path).', runId)
  }
  let projectId = ''
  let rawPath = ''
  try {
    projectId = decodeURIComponent(rest.slice(0, firstSlash))
    rawPath = decodeURIComponent(rest.slice(firstSlash + 1))
  } catch {
    return htmlResponse(400, 'Gemo preview — bad request', 'Malformed percent-encoding in preview URL.', runId)
  }
  if (!projectId) {
    return htmlResponse(400, 'Gemo preview — bad request', 'Empty project id.', runId)
  }
  const filePath = normalizeProjectPath(rawPath)
  if (filePath === null) {
    return htmlResponse(
      403,
      'Gemo preview — forbidden',
      `Path "${escapeHtml(rawPath)}" escapes the project root. Only files inside this published project can be served.`,
      runId
    )
  }

  const meta = (await idbGet<PreviewMeta>(STORE_META, projectId)) ?? null
  if (!meta) {
    return htmlResponse(
      404,
      'Gemo preview — no project',
      `No published preview project "${escapeHtml(projectId)}" (it may have been closed, or the workspace snapshot was cleared). Re-open the live project to publish it again.`,
      runId
    )
  }

  const candidates = filePath
    ? [filePath]
    : [meta.entry, 'index.html', 'index.htm']
  const lastSegment = filePath.split('/').pop() ?? ''
  if (filePath && !lastSegment.includes('.')) {
    candidates.push(`${filePath}/index.html`, `${filePath}/index.htm`)
  }

  for (const candidate of candidates) {
    const record = await idbGet<PreviewRecord>(STORE_FILES, `${projectId}${FILE_KEY_SEP}${candidate}`)
    if (!record) {
      continue
    }
    const contentType = record.contentType || mimeOf(candidate)
    const isHtml = contentType.startsWith('text/html')
    const body =
      isHtml && typeof record.content === 'string' ? injectBridge(record.content, runId) : record.content
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
        'X-Gemo-Preview': projectId,
        'X-Gemo-Preview-Path': encodeURIComponent(candidate),
      },
    })
  }

  const tried = candidates.map((candidate) => `/${candidate}`).join(', ')
  return htmlResponse(
    404,
    'Gemo preview — 404',
    [
      `<strong>404 — file not found in this project</strong>`,
      `<div>Requested: <code>${escapeHtml(`/${rawPath}`)}</code></div>`,
      `<div>Tried: <code>${escapeHtml(tried)}</code></div>`,
      `<div>The project entry is <code>${escapeHtml(`/${meta.entry}`)}</code>. Reference the file from the entry, or write it in the chat before reloading.</div>`,
    ].join(''),
    runId
  )
}

/* ==========================================================================
 * PWA fetch strategies
 * ========================================================================== */

/** Navigations: network-first; the fresh HTML also refreshes the cached shell
 *  so the next offline visit matches the deployed build. Offline → cached
 *  shell → inline offline page. */
const handleNavigation = async (request: Request): Promise<Response> => {
  const cache = await caches.open(SHELL_CACHE)
  try {
    const response = await fetch(request)
    if (response.ok) {
      cache.put('/', response.clone()).catch(() => {})
    }
    return response
  } catch {
    const cached = (await cache.match('/')) ?? (await cache.match(new URL('/', self.location.origin).toString()))
    return cached ?? offlineFallbackPage()
  }
}

/** Content-hashed chunks under /static/*: cache-first (immutable filenames). */
const handleStaticAsset = async (request: Request): Promise<Response> => {
  const cache = await caches.open(RUNTIME_CACHE)
  const cached = await cache.match(request)
  if (cached) {
    return cached
  }
  try {
    const response = await fetch(request)
    if (response.ok) {
      cache.put(request, response.clone()).catch(() => {})
      void trimRuntimeCache()
    }
    return response
  } catch {
    return new Response('', { status: 504, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
  }
}

/** Icons + manifest: stale-while-revalidate (fresh copy every fetch). */
const handleImmutableRootFile = async (request: Request): Promise<Response> => {
  const cache = await caches.open(SHELL_CACHE)
  const cached = await cache.match(request)
  const refresh = fetch(request)
    .then((response) => {
      if (response.ok) {
        cache.put(request, response.clone()).catch(() => {})
      }
      return response
    })
    .catch(() => null)
  if (cached) {
    return cached
  }
  const fresh = await refresh
  return fresh ?? new Response('', { status: 504, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      try {
        await precacheShell()
      } catch {
        // A failed precache (e.g. first install while briefly offline) must not
        // block the worker: navigations still populate the shell at runtime.
      }
    })(),
  )
  // No automatic skipWaiting: the page decides when it is safe to switch.
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys()
      await Promise.all(
        names.map((name) => {
          if (CACHE_ALLOWLIST.includes(name)) {
            return null
          }
          // Delete every previous build's cache (and unrelated caches).
          const ours = OLD_CACHE_PREFIXES.some((prefix) => name.startsWith(prefix))
          return ours || !CACHE_ALLOWLIST.includes(name) ? caches.delete(name) : null
        }),
      )
      await self.clients.claim()
    })(),
  )
})

self.addEventListener('message', (event) => {
  const data = event.data as { type?: string } | null
  if (data?.type === 'gemo-preview-ping' && event.source) {
    ;(event.source as Client).postMessage({ source: 'gemo-preview-server', type: 'pong' })
  }
  if (data?.type === 'gemo-cache-trim') {
    event.waitUntil?.(trimRuntimeCache())
  }
  // The page sends this only after user consent and only when no reply is
  // streaming, so the new worker activates between turns — never mid-stream.
  if (data?.type === 'gemo-skip-waiting') {
    event.waitUntil?.(self.skipWaiting())
  }
})

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)

  // ---- 1. Preview server first (unchanged behavior) ----
  if (url.pathname.startsWith(PREFIX) && url.origin === self.location.origin) {
    if (event.request.method !== 'GET' && event.request.method !== 'HEAD') {
      event.respondWith(
        new Response('Preview server serves GET/HEAD only', {
          status: 405,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        }),
      )
      return
    }
    event.respondWith(
      handlePreviewRequest(url).catch((error: unknown) =>
        htmlResponse(
          500,
          'Gemo preview — server error',
          `Preview server failed to serve this request: ${escapeHtml(error instanceof Error ? error.message : String(error))}`,
          url.searchParams.get('gemoRun') ?? ''
        )
      )
    )
    return
  }

  // ---- 2. Never intercept anything else cross-origin or non-GET ----
  if (url.origin !== self.location.origin || event.request.method !== 'GET') {
    return
  }

  // ---- 3. The API stays live-only ----
  if (url.pathname.startsWith(API_PREFIX)) {
    return
  }

  // ---- 4. Navigations: network-first + offline shell ----
  if (event.request.mode === 'navigate') {
    event.respondWith(handleNavigation(event.request))
    return
  }

  // ---- 5. Hashed chunks: cache-first (never cache unhashed dev bundles) ----
  if (
    url.pathname.startsWith(STATIC_PREFIX) &&
    !url.pathname.includes('.hot-update.') &&
    /\.[0-9a-f]{8,}\./i.test(url.pathname)
  ) {
    event.respondWith(handleStaticAsset(event.request))
    return
  }

  // ---- 6. Icons + manifest: stale-while-revalidate ----
  if (IMMUTABLE_ROOT_FILES.has(url.pathname)) {
    event.respondWith(handleImmutableRootFile(event.request))
    return
  }

  // Everything else: pass through to the network untouched.
})
