
/// <reference lib="webworker" />
import { buildBridgeSource } from './services/preview/bridgeSource.js'

declare const self: ServiceWorkerGlobalScope

const DB_NAME = 'gemo-preview-server'
const DB_VERSION = 1
const STORE_FILES = 'files'
const STORE_META = 'meta'
const FILE_KEY_SEP = '\u0000'
const PREFIX = '/__gemo-preview/'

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
  // فهرس الدليل: طلب مجلد بلا امتداد → index.html داخله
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
        // ES modules من إطار معزول الأصل (sandbox بلا allow-same-origin) تُجلب
        // بوضع CORS — الترويسة تجعل <script type="module"> يعمل داخل العزل نفسه.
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
      `<div>The project entry is <code>${escapeHtml(`/${meta.entry}`)}</code>. Reference the file from the entry, or write it with the agent before reloading.</div>`,
    ].join(''),
    runId
  )
}

self.addEventListener('install', () => {
  void self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

self.addEventListener('message', (event) => {
  const data = event.data as { type?: string } | null
  if (data?.type === 'gemo-preview-ping' && event.source) {
    ;(event.source as Client).postMessage({ source: 'gemo-preview-server', type: 'pong' })
  }
})

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (!url.pathname.startsWith(PREFIX) || url.origin !== self.location.origin) {
    return
  }
  if (event.request.method !== 'GET' && event.request.method !== 'HEAD') {
    event.respondWith(
      new Response('Preview server serves GET/HEAD only', {
        status: 405,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      })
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
})
