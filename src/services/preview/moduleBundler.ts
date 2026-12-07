/**
 * Module Bundler（v1.23.0 · مجمِّع مخطط ES modules إلى سكربت كلاسيكي واحد）:
 *
 * الحقيقة المُقاسة (تجارب حية داخل إطار معزول sandbox بلا same-origin):
 *  - السكربتات المضمَّنة نصيًا تعمل؛
 *  - أي مورد خارجي (blob: حتى للسكربت) يُرفض من أصل مبهم (CORS/origin check)؛
 *  - الصور/الوسائط (no-cors subresources) من blob تعمل.
 * لذلك لا يمكن تشغيل مخطط ES modules متعدد الملفات داخل الإطار المعزول إلا
 * بتجميعه نصيًا. هذا المجمِّع يحول الوحدات إلى مغلفات Node-style (CJS semantics):
 *  - الدورات مدعومة بدلالات Node (التصدير الجزئي — cache قبل التنفيذ)؛
 *  - import default / named / namespace / side-effect، export default/const/
 *    let/var/function/class/{...}/re-export، الاستيراد الديناميكي الحرفي؛
 *  - النصوص والتعليقات تُقنَّع قبل المسح (لا التقاط keywords داخل strings)؛
 *  - import.meta → كائن محلي { url: '/<path>' }.
 *
 * الحدود الصادقة (تُسجَّل warnings لا تُخفى):
 *  - الربط الحي (live bindings): القيم تُلقط وقت الاستدعاء الأول — إعادة إسناد
 *    exported let بعد الاستيراد لا تنعكس (نادر في المشاريع المولّدة)؛
 *  - import(متغير غير حرفي) لا يُحل ساكنًا — يبقى كما هو (خطأ وقت تشغيل صادق)؛
 *  - بناء الجملة الغريب (private fields في export patterns إلخ) خارج التغطية.
 */

type MaskedEntry = { kind: 'string'; quote: string; text: string } | { kind: 'comment'; text: string }

type Masked = {
  code: string
  restore: (source: string) => string
  /** فك مواصفِر استيراد مُقنَّع ('M<n>' بين علامتي اقتباس) إلى نصه الأصلي */
  decodeSpec: (capture: string) => string | null
}

/** قناع السلاسل النصية والتعليقات — لا التقاط import/export داخلها؛
 *  علامات الاقتباس تبقى في الكود المقنّع (المسوحات ترى المواصفات بينها) */
const maskStringsAndComments = (source: string): Masked => {
  const NUL = String.fromCharCode(0) // علامة القناع — حرف تحكم لا يظهر في مصادر طبيعية
  const entries: MaskedEntry[] = []
  let out = ''
  let i = 0
  const n = source.length
  const emit = (entry: MaskedEntry): string => {
    entries.push(entry)
    return `${NUL}M${entries.length - 1}${NUL}`
  }
  while (i < n) {
    const ch = source[i]
    const next = source[i + 1]
    if (ch === '/' && next === '/') {
      let j = source.indexOf('\n', i)
      if (j === -1) {
        j = n
      }
      out += emit({ kind: 'comment', text: source.slice(i, j) })
      i = j
      continue
    }
    if (ch === '/' && next === '*') {
      let j = source.indexOf('*/', i + 2)
      j = j === -1 ? n : j + 2
      out += emit({ kind: 'comment', text: source.slice(i, j) })
      i = j
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1
      while (j < n) {
        if (source[j] === '\\') {
          j += 2
          continue
        }
        if (source[j] === ch) {
          j += 1
          break
        }
        // قالب نصي متعدد الأسطر — التقدم البسيط يكفي (لا نحلل ${} المتداخل)
        j += 1
      }
      out += ch + emit({ kind: 'string', quote: ch, text: source.slice(i + 1, j - 1) }) + ch
      i = j
      continue
    }
    out += ch
    i += 1
  }
  const maskRe = new RegExp(NUL + 'M(\\d+)' + NUL, 'g')
  const restore = (masked: string): string =>
    masked.replace(maskRe, (_m, index: string) => {
      const entry = entries[Number(index)]
      if (!entry) {
        return ''
      }
      // الكود المقنّع يحتفظ بعلامات الاقتباس حول العلامة — الاستعادة تعيد النص فقط
      return entry.text
    })
  const decodeSpec = (capture: string): string | null => {
    const m = capture.match(new RegExp('^' + NUL + 'M(\\d+)' + NUL + '$'))
    if (!m) {
      return null
    }
    const entry = entries[Number(m[1])]
    return entry && entry.kind === 'string' ? entry.text : null
  }
  return { code: out, restore, decodeSpec }
}

export type BundledGraph = {
  /** السكربت الكلاسيكي الكامل (تشغيل الدخول عند النهاية) */
  code: string
  /** مسارات الوحدات المدرجة */
  modules: string[]
  warnings: string[]
}

const JS_EXT = /\.(m?js|cjs)$/i

export type BundlerIo = {
  /** حل مرجع → مسار مشروع مُطبَّع (null = غير موجود/خارجي) */
  resolve: (ref: string, fromPath: string) => string | null
  /** نص ملف وحدة */
  read: (path: string) => string | null
}

const identifierSafe = (path: string): string =>
  'm' + Array.from(path).map((ch) => (/[A-Za-z0-9_$]/.test(ch) ? ch : '_')).join('')

export const bundleModuleGraph = (
  entryPaths: readonly string[],
  io: BundlerIo
): BundledGraph | null => {
  const modules = new Map<string, { code: string; deps: { varName: string; path: string }[] }>()
  const warnings: string[] = []
  const queue: string[] = [...entryPaths]

  const transformModule = (path: string, source: string): { code: string; deps: { varName: string; path: string }[] } => {
    const masked = maskStringsAndComments(source)
    let code = masked.code
    const stubs: string[] = []

    // import.meta → متغير محلي (يُعرَّف في المغلف)
    code = code.replace(/\bimport\s*\.meta\b/g, '__gemo_import_meta')

    // جمع التبعيات + إعادة كتابة الاستيرادات الثابتة
    const importRe =
      /\bimport\s+(?:([A-Za-z_$][\w$]*)\s*,\s*)?(?:(\{[^}]*\})|(\*\s+as\s+[A-Za-z_$][\w$]*)|([A-Za-z_$][\w$]*))?\s*(?:from\s*)?(['"])([^'"\n]+)\5\s*;?/g
    const dynamicRe = /\bimport\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g
    const required = new Map<string, { varName: string; path: string }>() // spec → reqVar + المسار
    // المواصفات المقنّعة تُفك من الخزنة وقت إعادة الكتابة
    const decodeSpec = (capture: string): string => masked.decodeSpec(capture) ?? capture

    const reqVarFor = (spec: string, fromPath: string): string | null => {
      const existing = required.get(spec)
      if (existing) {
        return existing.varName
      }
      const resolvedPath = io.resolve(spec, fromPath)
      if (!resolvedPath || !io.read(resolvedPath)) {
        warnings.push(`module "${path}" imports missing "${spec}"`)
        return null
      }
      const varName = `__gemo_r_${identifierSafe(resolvedPath)}`
      required.set(spec, { varName, path: resolvedPath })
      queue.push(resolvedPath)
      return varName
    }

    // استيراد غير قابل للحل → stub يرمي خطأً صادقًا وقت الاستخدام (لا استيراد خام
    // يبقى في الكود — SyntaxError قطعي داخل الإطار المعزول)
    const stubVarFor = (spec: string): string => {
      const safe = identifierSafe(`${path}:${spec}`)
      // v1.51.0 (item 28): escape exactly what the emitted single-quoted
      // string needs — the previous /\"/ regex flagged an unnecessary escape
      // and left single quotes unescaped inside the message.
      const quotedSpec = spec.replace(/"/g, '\\"').replace(/'/g, "\\'")
      stubs.push(
        `const __gemo_stub_${safe} = new Proxy({}, { get(_t, prop) { throw new Error('[gemo-preview] "${quotedSpec}" (imported by ${path}) is not available in the preview: ' + String(prop)); } });`
      )
      return `__gemo_stub_${safe}`
    }
    // استيراد ديناميكي حرفي → Promise.resolve(req)
    code = code.replace(dynamicRe, (_match, _q, specCapture: string) => {
      const spec = decodeSpec(specCapture)
      const varName = spec ? reqVarFor(spec, path) : null
      if (!varName) {
        const stub = stubVarFor(spec ?? 'dynamic import')
        return `Promise.resolve(${stub})`
      }
      return `Promise.resolve(${varName})`
    })

    // استيراد ثابت
    code = code.replace(importRe, (_match, _defaultImp, namedImp, nsImp, bareImp, _q, specCapture: string) => {
      const spec = decodeSpec(specCapture)
      const varName = spec ? reqVarFor(spec, path) : null
      if (!varName) {
        // فشل الحل (مفقود/حزم npm): كامل العبارة يتحول إلى stub — لا استيراد خام
        const spec2 = spec ?? 'unknown'
        const parts2: string[] = []
        if (bareImp) parts2.push(`const ${bareImp} = ${stubVarFor(spec2)}`)
        if (nsImp) parts2.push(`const ${nsImp.replace(/^\*\s+as\s+/, '')} = ${stubVarFor(spec2)}`)
        if (namedImp) {
          for (const binding of namedImp.slice(1, -1).split(',').map((s2: string) => s2.trim()).filter(Boolean)) {
            const m2 = binding.match(/^([A-Za-z_$][\w$]*)(\s+as\s+([A-Za-z_$][\w$]*))?$/)
            if (m2) parts2.push(`const ${m2[3] ?? m2[1]} = ${stubVarFor(spec2)}.${m2[1]}`)
          }
        }
        return parts2.length > 0 ? parts2.join(';\n') + ';' : ''
      }
      const parts: string[] = []
      if (bareImp) {
        parts.push(`const ${bareImp} = ${varName}.default !== undefined ? ${varName}.default : ${varName}`)
      }
      if (nsImp) {
        const nsName = nsImp.replace(/^\*\s+as\s+/, '')
        parts.push(`const ${nsName} = ${varName}`)
      }
      if (namedImp) {
        // { a, b as c } → const a = req.a, c = req.b
        const bindings = namedImp
          .slice(1, -1)
          .split(',')
          .map((item: string) => item.trim())
          .filter(Boolean)
        for (const binding of bindings) {
          const m = binding.match(/^([A-Za-z_$][\w$]*)(\s+as\s+([A-Za-z_$][\w$]*))?$/)
          if (!m) {
            warnings.push(`module "${path}": unsupported import binding "${binding}"`)
            continue
          }
          const imported = m[1]
          const local = m[3] ?? m[1]
          parts.push(`const ${local} = ${varName}.${imported}`)
        }
      }
      // استيراد جانبي فقط (بلا أي ربط)
      if (parts.length === 0) {
        return `__gemo_side_effect(${varName});`
      }
      return parts.join(';\n') + ';'
    })

    // ---------- التصدير ----------
    // export default
    code = code.replace(/\bexport\s+default\b/, '__gemo_exports.default =')

    // export * from / export {..} from (re-export)
    code = code.replace(
      /\bexport\s*\{\s*([^}]*)\}\s*from\s*(['"])([^'"\n]+)\2\s*;?/g,
      (_match, names: string, _q, specCapture: string) => {
        const spec = decodeSpec(specCapture)
        const varName = spec ? reqVarFor(spec, path) : null
        if (!varName) {
          const stub = stubVarFor(spec ?? 're-export')
          const assigns = names.split(',').map((item) => item.trim()).filter(Boolean).map((binding) => {
            const m2 = binding.match(/^([A-Za-z_$][\w$]*)(\s+as\s+([A-Za-z_$][\w$]*))?$/)
            return m2 ? `__gemo_exports.${m2[3] ?? m2[1]} = ${stub}.${m2[1]};` : ''
          }).filter(Boolean)
          return assigns.join('\n')
        }
        const bindings = names
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
        const assigns = bindings.map((binding) => {
          const m = binding.match(/^([A-Za-z_$][\w$]*)(\s+as\s+([A-Za-z_$][\w$]*))?$/)
          if (!m) {
            return ''
          }
          return `__gemo_exports.${m[3] ?? m[1]} = ${varName}.${m[1]};`
        })
        return assigns.join('\n')
      }
    )
    code = code.replace(/\bexport\s*\*\s*from\s*(['"])([^'"\n]+)\1\s*;?/g, (_match, _q, specCapture: string) => {
      const spec = decodeSpec(specCapture)
      const varName = spec ? reqVarFor(spec, path) : null
      if (!varName) {
        const stub = stubVarFor(spec ?? 'export *')
        return `Object.assign(__gemo_exports, ${stub});`
      }
      return `Object.assign(__gemo_exports, ${varName});`
    })

    // export const/let/var — إزالة الكلمة وإضافة إسناد نهائي (بعد اكتمال الإعلانات)
    const exportedNames: string[] = []
    code = code.replace(
      /\bexport\s+(const|let|var)\s+([A-Za-z_$][\w$]*)/g,
      (match, kind: string, name: string, offset: number, full: string) => {
        exportedNames.push(name)
        // التصريح المتعدد (const a = 1, b = 2): الاسم الثاني خارج الالتقاط — تحذير صادق
        const tail = full.slice(offset + match.length, offset + match.length + 160)
        if (/^\s*=[^;\n]*,\s*[A-Za-z_$][\w$]*\s*[=;,)\n]/.test(tail)) {
          warnings.push(`module "${path}": multi-name export declaration — only "${name}" is re-exported`)
        }
        void kind
        return `${kind} ${name}`
      }
    )

    // export function / class
    code = code.replace(
      /\bexport\s+(async\s+)?(function\*?|class)\s+([A-Za-z_$][\w$]*)/g,
      (_match, asyncKw: string, kind: string, name: string) => {
        exportedNames.push(name)
        return `${asyncKw ?? ''}${kind} ${name}`
      }
    )

    // export { a, b as c } (بلا from — بقي بعد استبدال re-exports)
    code = code.replace(/\bexport\s*\{\s*([^}]*)\}\s*;?/g, (_match, names: string) => {
      const bindings = names
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
      const assigns = bindings
        .map((binding) => {
          const m = binding.match(/^([A-Za-z_$][\w$]*)(\s+as\s+([A-Za-z_$][\w$]*))?$/)
          if (!m) {
            warnings.push(`module "${path}": unsupported export binding "${binding}"`)
            return ''
          }
          exportedNames.push(m[3] ?? m[1])
          return `__gemo_exports.${m[3] ?? m[1]} = ${m[1]};`
        })
        .filter(Boolean)
      return assigns.join('\n')
    })

    let restored = masked.restore(code)
    if (exportedNames.length > 0) {
      restored += `\n;Object.assign(__gemo_exports, { ${exportedNames.map((name) => `${JSON.stringify(name)}: ${name}`).join(', ')} });`
    }
    if (stubs.length > 0) {
      restored = stubs.join('\n') + '\n' + restored
    }
    return { code: restored, deps: [...required.values()] }
  }

  // BFS عبر المخطط
  while (queue.length > 0) {
    const path = queue.shift()!
    if (modules.has(path) || !JS_EXT.test(path)) {
      continue
    }
    const source = io.read(path)
    if (source === null) {
      warnings.push(`module "${path}" is missing from the project`)
      continue
    }
    modules.set(path, transformModule(path, source))
  }

  if (modules.size === 0) {
    return null
  }

  const registry = [...modules.entries()]
    .map(([path, node]) => {
      const body = node.code.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--')
      // إعلانات التبعيات داخل الجسم قبل الكود — const مرتبطة بـ __gemo_req
      const depLines = node.deps
        .map((dep) => `  const ${dep.varName} = __gemo_req(${JSON.stringify(dep.path)});`)
        .join('\n')
      return `__gemo_modules[${JSON.stringify(path)}] = function (__gemo_exports, __gemo_module, __gemo_import_meta) {\n${depLines}\n${body}\n};`
    })
    .join('\n\n')

  const runtime = `
;(function () {
  var __gemo_modules = Object.create(null);
  var __gemo_cache = Object.create(null);
  function __gemo_req(path) {
    if (__gemo_cache[path]) { return __gemo_cache[path].exports; }
    var mod = (__gemo_cache[path] = { exports: {} });
    var def = __gemo_modules[path];
    if (!def) { console.error('[gemo-preview] missing module: ' + path); return mod.exports; }
    try {
      def.call(mod.exports, mod.exports, mod, { url: path });
    } catch (err) {
      console.error('[gemo-preview] module "' + path + '" threw: ' + (err && err.message ? err.message : String(err)));
      throw err;
    }
    return mod.exports;
  }
  var __gemo_side_effect = function (mod) { void mod; };
  ${registry}
  ${entryPaths.map((entry) => `__gemo_req(${JSON.stringify(entry)});`).join('\n  ')}
})();`

  return { code: runtime, modules: [...modules.keys()], warnings }
}
