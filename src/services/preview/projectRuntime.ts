import type { PreviewFile } from './webPreview.js'
import { previewContentType } from './previewMime.js'
import { buildBridgeSource } from './bridgeSource.js'
import { bundleModuleGraph } from './moduleBundler.js'

/**
 * Project Runtime Assembler（v1.23.0 · محرك تشغيل المشاريع الحقيقي — العزل مصون）:
 *
 * السبب الجذري القديم: كان التجميع يبحث باسم الملف فقط (basename) — الصور والخطوط
 * وurl() داخل CSS وES modules والصفحات المتعددة لم تُقدَّم أبدًا، وسلاسل الاستعلام
 * والمسارات المتداخلة والأسماء المكررة تكسر البحث.
 *
 * هذا المحرك يحل كل مرجع بكامل مساره (نسبي لدليل الملف المُحيل، مع تجريد
 * الاستعلام/الجزء ومنع الخروج من الجذر) ثم:
 *  - CSS/JS للدخول تُضمَّن (نفس مسار v1.6.0 الآمن ضد </style>/</script>)؛
 *  - كل أصل محلي (صورة/خط/svg/وسائط) يتحول إلى blob URL بأصل MIME الصحيح؛
 *  - url(...) داخل CSS المضمَّن يُعاد كتابته إلى blob URLs؛
 *  - مخطط ES modules يُبنى كاملاً: كل مواصفِر يُعاد كتابته إلى مسار مطلق
 *    /<path> وimport map تربط المسار → blob URL — الدورات مدعومة (التحليل
 *    وقت التشغيل لا وقت البناء)، والاستيراد الديناميكي بالسلسلة الحرفية يعمل؛
 *  - المراجع المفقودة تُسجَّل missing[] وتُحقن كأخطاء console حقيقية داخل
 *    الصفحة (لا انهيار صامت) — الوكيل والمستخدم يرى سبب الفراغ بدقة.
 *
 * الحدود الصادقة (موثقة للمستخدم/الوكيل):
 *  - إطار اللوحة المعزول (sandbox بلا same-origin): Chromium لا يوجّه طلباته
 *    إلى Service Worker — لذلك التشغيل المعزول يعتمد هذا المحرك (blob/تضمين)،
 *    والخادم الحقيقي (previewServer.ts) يخدم علامة التبويب المستقلة حيث تعمل
 *    دلالات HTTP الكاملة (تحديث/تاريخ/صفحات متعددة) بلا قيود؛
 *  - import maps: Chrome 89+/Firefox 108+/Safari 16.4+ — أقدم Safari 16.0–16.3
 *    يفقد الاستيراد المعاد الكتابة (يُسجَّل تحذير، الصفحة تعمل بدون الوحدات)؛
 *  - import(متغير) ديناميكي غير حرفي لا يمكن حله ساكنًا — يُسجَّل تحذير صادق.
 */

export type AssembledRuntime = {
  doc: string
  entry: string
  inlined: string[]
  /** مراجع حلّت إلى أصول منشورة (للتشخيص) */
  rewritten: string[]
  /** مراجع مفقودة من المشروع (تُحقن كأخطاء console في الصفحة) */
  missing: string[]
  /** تحذيرات صادقة (حدود بيئة/قواعد لم تُطبَّق) */
  warnings: string[]
  /** blob URLs المُنشأة لهذا التجميع — تُحرَّر عبر releaseProjectBlobs */
  blobCount: number
}

/** تسجيل blob URLs حسب التجميع (مفتاح = runId) — التحرير عند إعادة التحميل/الإغلاق */
const blobRegistry = new Map<string, string[]>()

export const releaseProjectBlobs = (runId: string): void => {
  const urls = blobRegistry.get(runId)
  if (!urls) {
    return
  }
  for (const url of urls) {
    try {
      URL.revokeObjectURL(url)
    } catch {
      // revoked already
    }
  }
  blobRegistry.delete(runId)
}

const registerBlob = (runId: string, url: string): void => {
  const list = blobRegistry.get(runId)
  if (list) {
    list.push(url)
  } else {
    blobRegistry.set(runId, [url])
  }
}

// ---------- حل المسارات (نسبي لدليل الملف المُحيل) ----------

const dirnameOf = (path: string): string => {
  const index = path.lastIndexOf('/')
  return index <= 0 ? '' : path.slice(0, index)
}

/** تجريد الاستعلام/الجزء من المرجع */
const stripRefDecorations = (ref: string): string => ref.split('#')[0].split('?')[0]

/** حل مرجع نسبي/مطلق إلى مسار مشروع مُطبَّع — null = خروج من الجذر */
export const resolveProjectRef = (baseDir: string, ref: string): string | null => {
  const cleaned = stripRefDecorations(ref.trim())
  if (!cleaned) {
    return null
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(cleaned) || cleaned.startsWith('//')) {
    return null // رابط خارجي (http:, data:, blob:...) — ليس ملف مشروع
  }
  const segments: string[] = []
  const baseSegments = baseDir ? baseDir.split('/') : []
  const rawSegments = cleaned.startsWith('/') ? cleaned.split('/') : [...baseSegments, ...cleaned.split('/')]
  for (const segment of rawSegments) {
    if (!segment || segment === '.') {
      continue
    }
    if (segment === '..') {
      if (segments.length === 0) {
        return null // خروج من جذر المشروع
      }
      segments.pop()
      continue
    }
    segments.push(segment)
  }
  return segments.join('/') || null
}

// ---------- المخطط النصي للأصول والوحدات ----------

const ATTR_REF_RE = /(\s(?:src|href|poster|data-src)\s*=\s*)("([^"]*)"|'([^']*)')/gi

const CSS_URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi

// ---------- المحرك ----------

type RuntimeInput = {
  files: PreviewFile[]
  entryHint?: string
  runId: string
  /** توليد blob URLs (الخيط الرئيسي) — false في اختبارات Node (تحليل فقط) */
  createBlobs?: boolean
}

export const assembleProjectRuntime = ({
  files,
  entryHint,
  runId,
  createBlobs = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function',
}: RuntimeInput): AssembledRuntime | null => {
  // فهرس بكامل المسار المُطبَّع + (للتوافق) الاسم الأخير فقط
  const byPath = new Map<string, PreviewFile>()
  for (const file of files) {
    const path = resolveProjectRef('', file.name)
    if (path) {
      byPath.set(path, file)
    }
  }
  const basenameIndex = new Map<string, PreviewFile>()
  for (const [path, file] of byPath) {
    const base = path.split('/').pop()!
    if (!basenameIndex.has(base)) {
      basenameIndex.set(base, file)
    }
  }

  const resolveFile = (ref: string, baseDir: string): { path: string; file: PreviewFile } | null => {
    const path = resolveProjectRef(baseDir, ref)
    if (!path) {
      return null
    }
    const exact = byPath.get(path)
    if (exact) {
      return { path, file: exact }
    }
    // توافق قديم: مرجع باسم أخير (مشاريع مسطحة تُحيل بلا مسار)
    const base = path.split('/').pop()!
    const fallback = basenameIndex.get(base)
    if (fallback) {
      const realPath = resolveProjectRef('', fallback.name)
      return realPath ? { path: realPath, file: fallback } : null
    }
    return null
  }

  // اختيار الدخول (نفس أسبقية v9.7.2)
  const entryCandidates = [
    ...(entryHint ? [entryHint] : []),
    'index.html',
    'index.htm',
    ...[...byPath.keys()].filter((path) => /\.html?$/i.test(path)),
  ]
  let entryPath = ''
  for (const candidate of entryCandidates) {
    const resolved = resolveFile(candidate, '')
    if (resolved && /\.html?$/i.test(resolved.path)) {
      entryPath = resolved.path
      break
    }
  }
  if (!entryPath) {
    return null
  }
  const entryFile = byPath.get(entryPath)!
  const missing: string[] = []
  const rewritten: string[] = []
  const warnings: string[] = []
  let blobCount = 0

  /** blob URL لأصل منشور (يُنشأ مرة لكل مسار لكل تجميع) */
  const blobUrlCache = new Map<string, string>()
  const blobUrlFor = (path: string): string | null => {
    const cached = blobUrlCache.get(path)
    if (cached) {
      return cached
    }
    const file = byPath.get(path)
    if (!file || !createBlobs) {
      return null
    }
    try {
      const url = URL.createObjectURL(new Blob([file.content], { type: previewContentType(path) }))
      blobUrlCache.set(path, url)
      registerBlob(runId, url)
      blobCount += 1
      return url
    } catch {
      return null
    }
  }

  // ---------- 1) مخطط ES modules: مجمِّع Node-style (المصدر الوحيد) ----------
  // الإطار المعزول يرفض كل الموارد الخارجية (حتى blob scripts) — الدخول الوحيد
  // للتشغيل هو تضمين نصي. المجمِّع يوفر دلالات Node (الدورات + التصدير الجزئي).
  const bundlerWarnings: string[] = []
  const bundleEntries: string[] = []
  // ---------- 2) CSS: تضمين + إعادة كتابة url() → blob URLs ----------
  const processCss = (cssText: string, cssPath: string, depth = 0): string => {
    if (depth > 8) {
      return cssText // حماية دورات @import
    }
    const baseDir = dirnameOf(cssPath)
    // @import → تضمين الملف المُحال
    let out = cssText.replace(/@import\s+(?:url\()?(['"])([^'")]+)\1\)?\s*;/gi, (match, _q, ref: string) => {
      const resolved = resolveFile(ref, baseDir)
      if (!resolved || !/\.css$/i.test(resolved.path)) {
        missing.push(`${ref} (@import in ${cssPath})`)
        return match
      }
      rewritten.push(`${resolved.path} (css @import)`)
      return `/* inlined: ${resolved.path} */\n${processCss(resolved.file.content, resolved.path, depth + 1)}`
    })
    // url(...) → blob للصور/الوسائط (no-cors — تعمل من الأصل المبهم)؛
    // الخطوط → data: URL (جلب الخطوط CORS-mode: blob يُرفض من إطار مبهم، data: يعمل)
    out = out.replace(CSS_URL_RE, (match, quote, ref: string) => {
      const resolved = resolveFile(ref, baseDir)
      if (!resolved) {
        if (!/^[a-z][a-z0-9+.-]*:/i.test(ref) && !ref.startsWith('#') && !ref.startsWith('//')) {
          missing.push(`${ref} (css url() in ${cssPath})`)
        }
        return match
      }
      if (/\.(woff2?|ttf|otf|eot)$/i.test(resolved.path)) {
        const bytes = new TextEncoder().encode(resolved.file.content).length
        if (bytes > 1_500_000) {
          warnings.push(`font "${resolved.path}" (${Math.round(bytes / 1000)}KB) exceeds the 1.5MB inline cap — not embedded`)
          return match
        }
        rewritten.push(`${resolved.path} (css font data-url)`)
        return `url(data:${previewContentType(resolved.path)};charset=utf-8,${encodeURIComponent(resolved.file.content)})`
      }
      const url = blobUrlFor(resolved.path)
      if (!url) {
        missing.push(`${ref} (css url() in ${cssPath})`)
        return match
      }
      rewritten.push(`${resolved.path} (css url)`)
      return `url(${quote}${url}${quote})`
    })
    return out
  }

  // ---------- 3) HTML: تضمين + إعادة كتابة المراجع ----------
  const escapeAttr = (text: string): string =>
    text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

  let doc = entryFile.content
  const inlined: string[] = []
  const entryDir = dirnameOf(entryPath)

  // 3a. <link rel=stylesheet> → <style> مضمَّن (بمسار كامل + url() blob)
  doc = doc.replace(/<link\b[^>]*>/gi, (tag) => {
    if (!/rel\s*=\s*["']?stylesheet/i.test(tag)) {
      return tag
    }
    const href = tag.match(/href\s*=\s*["']([^"']+)["']/i)?.[1] ?? ''
    const resolved = resolveFile(href, entryDir)
    if (!resolved || !/\.css$/i.test(resolved.path)) {
      if (href && resolveProjectRef(entryDir, href)) {
        missing.push(`${href} (link from ${entryPath})`)
      }
      return tag
    }
    rewritten.push(`${resolved.path} (stylesheet)`)
    const css = processCss(resolved.file.content, resolved.path)
    inlined.push(resolved.path)
    return `<style data-gemo-inline="${escapeAttr(resolved.path)}">\n${css.replace(/<\/style/gi, '<\\/style')}\n</style>`
  })

  // 3b. <script src> → تضمين (كلاسيكي = نص مباشر؛ module = عنصر نائب للمُجمِّع)
  doc = doc.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (tag, attrs: string, _body: string) => {
    if (!/\bsrc\s*=/i.test(attrs)) {
      return tag
    }
    const src = attrs.match(/src\s*=\s*["']([^"']+)["']/i)?.[1] ?? ''
    const resolved = resolveFile(src, entryDir)
    if (!resolved) {
      if (src && resolveProjectRef(entryDir, src)) {
        missing.push(`${src} (script from ${entryPath})`)
      }
      return tag
    }
    if (!/\.(m?js)$/i.test(resolved.path)) {
      return tag
    }
    rewritten.push(`${resolved.path} (script)`)
    const keepAttrs = attrs.replace(/\ssrc\s*=\s*["'][^"']*["']/i, '')
    if (/type\s*=\s*["']module["']/i.test(attrs)) {
      // وحدة: عنصر نائب — يُستبدل بالحزمة المضمَّنة بعد بناء المخطط كاملاً
      const slot = bundleEntries.push(resolved.path) - 1
      return `<!--__GEMO_MODULE_BUNDLE_${slot}__-->`
    }
    const js = resolved.file.content.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--')
    inlined.push(resolved.path)
    return `<script${keepAttrs} data-gemo-inline="${escapeAttr(resolved.path)}">\n${js}\n</script>`
  })

  // 3d. بناء الحزمة المضمَّنة (كل عناصر الوحدات في المستند — cache مشترك)
  const bundleSlots: (string | null)[] = []
  if (bundleEntries.length > 0) {
    const bundle = bundleModuleGraph(bundleEntries, {
      resolve: (ref, fromPath) => resolveFile(ref, dirnameOf(fromPath))?.path ?? null,
      read: (path) => byPath.get(path)?.content ?? null,
    })
    if (bundle) {
      bundlerWarnings.push(...bundle.warnings)
      const bundleScript = `<script data-gemo-module-bundle>${bundle.code.replace(/<\/script/gi, '<\\/script')}</script>`
      for (let slot = 0; slot < bundleEntries.length; slot += 1) {
        bundleSlots.push(bundleScript)
        rewritten.push(`${bundleEntries[slot]} (module bundle)`)
      }
    } else {
      warnings.push(`module graph from [${bundleEntries.join(', ')}] could not be bundled`)
    }
  }
  for (let slot = 0; slot < bundleSlots.length; slot += 1) {
    doc = doc.replace(`<!--__GEMO_MODULE_BUNDLE_${slot}__-->`, bundleSlots[slot] ?? '')
  }

  // 3e. أصول HTML: img/source/video/audio/track/input[src]/favicon → blob
  doc = doc.replace(ATTR_REF_RE, (match, attrPart: string, _quoted: string, dq?: string, sq?: string) => {
    const ref = dq ?? sq ?? ''
    if (!ref) {
      return match
    }
    const resolved = resolveFile(ref, entryDir)
    if (!resolved) {
      return match // خارجي/خطاف — يبقى كما هو
    }
    const url = blobUrlFor(resolved.path)
    if (!url) {
      return match
    }
    rewritten.push(`${resolved.path} (html attr)`)
    return `${attrPart}"${url}"`
  })

  // 3f. روابط الصفحات (best-effort في الإطار المعزول — العلامة للتبويب الحقيقي تعمل دائماً)
  doc = doc.replace(/(\shref\s*=\s*)("([^"]*\.html?)"|'([^']*\.html?)')/gi, (match, attrPart: string, _q: string, dq?: string, sq?: string) => {
    const ref = dq ?? sq ?? ''
    const resolved = resolveFile(ref, entryDir)
    if (!resolved) {
      return match
    }
    const url = blobUrlFor(resolved.path)
    if (!url) {
      return match
    }
    rewritten.push(`${resolved.path} (page link)`)
    return `${attrPart}"${url}"`
  })

  // ---------- 4) الجسر + تشخيصات المراجع المفقودة ----------
  const bridge = buildBridgeSource({ runId })
  // التشخيصات الصادقة داخل الصفحة: ملفات مفقودة + تحذيرات المجمِّع (وحدات غير متاحة)
  const diagnostics = [...missing.map((m) => `missing project file: ${m}`), ...bundlerWarnings.map((w) => `module bundler: ${w}`)]
  const missingScript =
    diagnostics.length > 0
      ? `<script>(function(){for(const m of ${JSON.stringify(diagnostics)}){console.error('[gemo-preview] ' + m);}})();</script>`
      : ''
  const runtimeHead = `${bridge}${missingScript}`
  if (/<head[^>]*>/i.test(doc)) {
    doc = doc.replace(/<head[^>]*>/i, (match) => `${match}\n${runtimeHead}`)
  } else if (/<html[^>]*>/i.test(doc)) {
    doc = doc.replace(/<html[^>]*>/i, (match) => `${match}<head>${runtimeHead}</head>`)
  } else {
    doc = `<!doctype html><html><head><meta charset="utf-8">${runtimeHead}</head><body>${doc}</body></html>`
  }

  return { doc, entry: entryPath, inlined, rewritten, missing, warnings: [...warnings, ...bundlerWarnings], blobCount }
}
