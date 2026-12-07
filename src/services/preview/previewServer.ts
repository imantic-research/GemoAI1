import { buildBridgeSource } from './bridgeSource.js'
import { isHtmlContentType, previewContentType } from './previewMime.js'

/**
 * Preview Server Client（v1.23.0 · واجهة خادم المعاينة في الخيط الرئيسي）:
 * التطبيق هنا يُنشئ/يُحدّث/يحذف المشروع المنشور في IndexedDB التي يقرأها
 * العامل الخدمي (sw.js) عند كل طلب — النشر فوري وno-store يجعل كل تحميل
 * يرى أحدث حالة (لا لقطات قديمة). المشاريع معزولة بمفتاح `<projectId>`؛
 * الخادم لا يخدم إلا ما نُشر صراحة هنا.
 *
 * الحدود الصادقة:
 * - Service Worker يتطلب secure context (http://localhost / https) — file://
 *   أو المتصفحات بلا دعم تُرجع supported=false ويعود بقية التطبيق لمسار
 *   srcdoc القائم كما هو (سلوك محفوظ بالكامل).
 */

const DB_NAME = 'gemo-preview-server'
const DB_VERSION = 1
const STORE_FILES = 'files'
const STORE_META = 'meta'
const FILE_KEY_SEP = '\u0000'
export const PREVIEW_URL_PREFIX = '/__gemo-preview/'
const SW_URL = 'sw.js'
const SW_SCOPE = '/'

export type PreviewFileInput = { name: string; content: string }

/** تطبيع مسار المشروع (نفس دلالات الخادم lexical — بدون هروب من الجذر) */
export const normalizePreviewPath = (raw: string): string | null => {
  const segments: string[] = []
  for (const segment of raw.replace(/\\/g, '/').split('/')) {
    if (!segment || segment === '.') {
      continue
    }
    if (segment === '..') {
      if (segments.length === 0) {
        return null
      }
      segments.pop()
      continue
    }
    segments.push(segment)
  }
  return segments.join('/')
}

/** هل بيئة التشغيل تدعم خادم المعاينة إطلاقًا (http/https + ServiceWorker)؟ */
export const isPreviewServerSupported = (): boolean =>
  typeof navigator !== 'undefined' &&
  'serviceWorker' in navigator &&
  (location.protocol === 'https:' || location.protocol === 'http:')

let registrationPromise: Promise<ServiceWorkerRegistration | null> | null = null

/** تسجيل/جلب sw.js وانتظار تنشيطه (جاهزية حقيقية — لا تسجيل صامت لا يعمل) */
export const ensurePreviewServer = async (): Promise<ServiceWorkerRegistration | null> => {
  if (!isPreviewServerSupported()) {
    return null
  }
  registrationPromise ??= (async () => {
    try {
      const existing = await navigator.serviceWorker.getRegistration(SW_SCOPE)
      const registration =
        existing ??
        (await navigator.serviceWorker.register(SW_URL, {
          scope: SW_SCOPE,
          updateViaCache: 'none',
        }))
      // انتظار العامل النشط (أول تشغيل: install → activate)
      if (registration.active && registration.active.state === 'activated') {
        await navigator.serviceWorker.ready
        return registration
      }
      const worker = registration.installing ?? registration.waiting ?? registration.active
      if (worker) {
        await new Promise<void>((resolve) => {
          if (worker.state === 'activated') {
            resolve()
            return
          }
          worker.addEventListener('statechange', () => {
            if (worker.state === 'activated') {
              resolve()
            }
          })
          // مهلة حماية (ثانيتان) — فشل التنشيط لا يعلّق الواجهة
          setTimeout(resolve, 2000)
        })
      }
      await navigator.serviceWorker.ready
      return registration
    } catch {
      registrationPromise = null
      return null
    }
  })()
  return registrationPromise
}

/** ping حقيقي للعامل الخدمي — الجاهزية بالتخاطب لا بالافتراض */
const pingServer = async (timeoutMs = 2500): Promise<boolean> => {
  if (!isPreviewServerSupported()) {
    return false
  }
  const controller = navigator.serviceWorker.controller
  if (!controller) {
    return false
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      navigator.serviceWorker.removeEventListener('message', onPong)
      resolve(false)
    }, timeoutMs)
    // رد الـSW يصل صفحة العميل عبر navigator.serviceWorker 'message'
    // (event.source في الـSW هو العميل نفسه) — لا قناة MessageChannel هنا.
    const onPong = (event: MessageEvent) => {
      const data = event.data as { source?: string; type?: string } | null
      if (data?.source === 'gemo-preview-server' && data.type === 'pong') {
        clearTimeout(timer)
        navigator.serviceWorker.removeEventListener('message', onPong)
        resolve(true)
      }
    }
    navigator.serviceWorker.addEventListener('message', onPong)
    try {
      controller.postMessage({ type: 'gemo-preview-ping' })
    } catch {
      clearTimeout(timer)
      navigator.serviceWorker.removeEventListener('message', onPong)
      resolve(false)
    }
  })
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

type PreviewMeta = { entry: string; version: number; publishedAt: number; fileCount: number }

type TxResult = { ok: true; version: number; entry: string } | { ok: false; error: string }

/** نشر مشروع كامل (يدفع كل الملفات + meta في معاملة واحدة) */
export const publishPreviewProject = async (
  projectId: string,
  files: PreviewFileInput[],
  entryHint?: string
): Promise<TxResult> => {
  if (!isPreviewServerSupported()) {
    return { ok: false, error: 'preview server unsupported in this environment' }
  }
  if (!projectId) {
    return { ok: false, error: 'empty project id' }
  }
  // تطبيع المسارات + كشف مدخل HTML (نفس أسبقية محرك srcdoc)
  const normalized: { path: string; content: string; contentType: string }[] = []
  for (const file of files) {
    const path = normalizePreviewPath(file.name)
    if (!path || !file.content) {
      continue
    }
    normalized.push({ path, content: file.content, contentType: previewContentType(path) })
  }
  if (normalized.length === 0) {
    return { ok: false, error: 'no publishable files' }
  }
  const candidates = [
    ...(entryHint ? [normalizePreviewPath(entryHint) ?? ''] : []),
    'index.html',
    'index.htm',
    ...normalized.filter((file) => file.contentType.startsWith('text/html')).map((file) => file.path),
  ]
  const entry =
    candidates.find((candidate) =>
      normalized.some((file) => file.path === candidate && file.contentType.startsWith('text/html'))
    ) ?? ''
  if (!entry) {
    return { ok: false, error: 'no html entry' }
  }

  try {
    const db = await openDb()
    const version = await new Promise<number>((resolve, reject) => {
      const tx = db.transaction([STORE_FILES, STORE_META], 'readwrite')
      const filesStore = tx.objectStore(STORE_FILES)
      // حذف ملفات المشروع القديمة أولاً (الملفات المحذوفة من المشروع تختفي فعلاً)
      const range = IDBKeyRange.bound(`${projectId}${FILE_KEY_SEP}`, `${projectId}${FILE_KEY_SEP}\uffff`)
      filesStore.delete(range)
      for (const file of normalized) {
        filesStore.put(
          { content: file.content, contentType: file.contentType },
          `${projectId}${FILE_KEY_SEP}${file.path}`
        )
      }
      const previous = tx.objectStore(STORE_META).get(projectId)
      let nextVersion = 1
      previous.onsuccess = () => {
        nextVersion = ((previous.result as PreviewMeta | undefined)?.version ?? 0) + 1
        tx.objectStore(STORE_META).put(
          { entry, version: nextVersion, publishedAt: Date.now(), fileCount: normalized.length },
          projectId
        )
      }
      tx.oncomplete = () => resolve(nextVersion)
      tx.onerror = () => reject(tx.error)
    })
    return { ok: true, version, entry }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** تحديث/إضافة ملف واحد على مشروع منشور (مسار التزامن الحي من stream.ts) */
export const upsertPreviewFile = async (
  projectId: string,
  name: string,
  content: string
): Promise<TxResult> => {
  const path = normalizePreviewPath(name)
  if (!path || !projectId) {
    return { ok: false, error: 'invalid path or project id' }
  }
  try {
    const db = await openDb()
    const version = await new Promise<number>((resolve, reject) => {
      let resolvedVersion = 0
      const tx = db.transaction([STORE_FILES, STORE_META], 'readwrite')
      const metaStore = tx.objectStore(STORE_META)
      const previous = metaStore.get(projectId)
      previous.onsuccess = () => {
        const meta = previous.result as PreviewMeta | undefined
        if (!meta) {
          // مشروع غير منشور — لا تحديث صامت؛ المتصل يرى ok:false (version 0)
          return
        }
        tx.objectStore(STORE_FILES).put(
          { content, contentType: previewContentType(path) },
          `${projectId}${FILE_KEY_SEP}${path}`
        )
        resolvedVersion = meta.version + 1
        metaStore.put({ ...meta, version: resolvedVersion }, projectId)
      }
      tx.oncomplete = () => resolve(resolvedVersion)
      tx.onerror = () => reject(tx.error)
    })
    return version > 0 ? { ok: true, version, entry: '' } : { ok: false, error: 'project not published' }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** إلغاء نشر مشروع (إغلاق اللوحة / تنظيف الجلسة) — الخادم يرجع 404 بعد ذلك */
export const unpublishPreviewProject = async (projectId: string): Promise<boolean> => {
  if (!projectId) {
    return false
  }
  try {
    const db = await openDb()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_FILES, STORE_META], 'readwrite')
      tx.objectStore(STORE_FILES).delete(
        IDBKeyRange.bound(`${projectId}${FILE_KEY_SEP}`, `${projectId}${FILE_KEY_SEP}\uffff`)
      )
      tx.objectStore(STORE_META).delete(projectId)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    return true
  } catch {
    return false
  }
}

/** بناء عنوان معاينة حقيقي: /__gemo-preview/<id>/<entry>?gemoRun=<runId> */
export const previewServerUrl = (
  projectId: string,
  path = '',
  runId = ''
): string => {
  const query = runId ? `?gemoRun=${encodeURIComponent(runId)}` : ''
  return `${PREVIEW_URL_PREFIX}${encodeURIComponent(projectId)}/${path}${query}`
}

/** تشغيل جسر الكونسول كنص (للعرض) — يبقى مستهلكًا في srcdoc عبر webPreview.ts */
export const previewBridgeSourceFor = (runId: string): string =>
  buildBridgeSource({ runId })

/**
 * تهيئة الخادم عند إقلاع التطبيق: تسجيل sw.js + ping. النتيجة الحقيقية
 * تُحفظ (لا يُعاد الفحص في كل نشر) — الفشل صامت للواجهة لكنه مسجَّل للتشخيص.
 */
let serverReady: boolean | null = null

export const initPreviewServer = async (): Promise<boolean> => {
  if (serverReady !== null) {
    return serverReady
  }
  const registration = await ensurePreviewServer()
  if (!registration) {
    serverReady = false
    return false
  }
  // العامل الخدمي الجديد يصبح controller بعد claim — انتظار قصير ثم ping
  await new Promise((resolve) => setTimeout(resolve, 120))
  serverReady = await pingServer()
  return serverReady
}

/** جاهزية فعلية للنشر الآن (تُستخدم من اللوحة وpreview_run — لا افتراضات) */
export const isPreviewServerReady = async (): Promise<boolean> => {
  if (!isPreviewServerSupported()) {
    return false
  }
  if (serverReady === true) {
    return true
  }
  return initPreviewServer()
}

export { isHtmlContentType }
