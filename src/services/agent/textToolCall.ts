/**
 * v1.24.2（text tool-call root fix · نصي أداة استدعاء محلّل الجذر）：
 * بعض النماذج المدرَّبة على بروتوكول أدوات نصي (MiMo v2.6 وغيرها، عبر بوابات
 * لا تحوّل استدعاءاتها إلى tool_calls منظمة) تكتب الاستدعاء داخل نص الردّ نفسه:
 *
 *   <tool_call><function=list_project_files><parameter=path>.</parameter></function></tool_call>
 *   <tool_call>{"name": "list_project_files", "arguments": {"path": "."}}</tool_call>
 *
 * الحلقة القديمة كانت تتعامل مع النص كله كجواب نهائي → العلامات الخام تُعرض
 * للمستخدم حرفيًا ولا يُنفَّذ شيء (النموذج «يقول إنه سيعمل» ولا يعمل).
 * هذا المحلّل هو الجذر الوحيد للعلاج:
 * - يستخرج الاستدعاءات من نص الردّ (الصيغتان A وB أعلاه، استدعاءات متعددة،
 *   تسامح مع الاقتطاع — إغلاق مفقود للوسوم)؛
 * - يتجاهل ما داخل أسوار كود ``` تمامًا (مثال توثيقي لا يُنفَّذ أبدًا)؛
 * - يعيد النص المنظَّف (العلامات الخام تُزال من الردّ الظاهر)؛
 * - الاستدعاءات الناتجة تدخل مسار التنفيذ المنظَّم نفسه (AgentToolCall) —
 *   الأداة الصحيحة تُنفَّذ، والاسم المخترع يصطدم برسالة «unknown tool»
 *   الموجِّهة فيعيد النموذج المحاولة بالاسم الصحيح.
 */

import type { AgentToolCall } from '../api/types.js'
import { repairModelJson } from './jsonRepair.js'

/** صيغة A: <tool_call> <function=NAME> <parameter=KEY>VALUE</parameter>… </function> </tool_call> */
/** تسامح الاقتطاع: </function> أو </tool_call> المفقود في نهاية البث يُقبَل (يُنهى بنهاية النص) */
const FUNC_CALL_RE = /<tool_call>\s*<function=([^>]*)>([\s\S]*?)(?:<\/function>\s*(?:<\/tool_call>|(?=\S)|$)|(?=$))/gi
const PARAM_RE = /<parameter=([^>]*)>([\s\S]*?)(?:<\/parameter>|(?=<\/function>)|$)/gi
/**
 * صيغة C (حية من v1.24.2 E2E): <function=NAME> بلا غلاف <tool_call> — نمط
 * apply_patch الخام (<function=apply_patch><parameter=diff>*** Begin Patch…) —
 * اسم يجب أن يبدو كاسم أداة حقيقي، والمناطق المستهلكة من الصيغتين A/B تُستثنى.
 */
const BARE_FUNC_RE = /<function=([A-Za-z][A-Za-z0-9_.-]{1,63})>([\s\S]*?)(?:<\/function>\s*(?:<\/tool_call>|(?=\S)|$)|(?=$))/gi

/** هل يبدو النص اسم أداة مشروع (حارس ضد الإيجابيات الخاطئة للصيغة العارية)؟ */
const looksLikeToolName = (name: string): boolean => /^[A-Za-z][A-Za-z0-9_.-]{1,63}$/.test(name)

/**
 * v1.58.0（صيغ D/E/F — لقطة الإنتاج 2026-12-07：أسوار الأدوات المُعلَّمة تسربت خامًا）:
 * النماذج لا تكتب الاستدعاء داخل النثر فقط — تكتبه **سورًا مُعلَّمًا** باسم الأداة:
 *
 *   ```write_file
 *   path: gemo-ai.html
 *   content: "<!DOCTYPE html>\n<html …>"
 *   ```
 *
 * المحلّل القديم كان يعامل كل سور مُعلَّم كتوثيق محصَّن → الاستدعاء يظهر خامًا
 * للمستخدم («path:/content:» و«gemodoc» و«text» الفارغ)، وحلقة delivery rescue
 * تتكرر بلا نتيجة لأن صفر استدعاء يُنفَّذ فعليًا. الصيغ الثلاث الجديدة:
 *
 * D — سور لغته اسم أداة (snake_case يحوي _) → جسمه key: value (YAML-ish متسامح:
 *     اقتباس يمتد سطورًا مع تهريب JSON، JSON مضمّن، block scalar) → استدعاء حقيقي.
 * E — سور مغلَّف (text/json/tool/function) يحمل ظرف استدعاء ({name,arguments}
 *     JSON أو name:/arguments: نصي) → استدعاء.
 * F — سور أي لغة سطره الأول filename:/path: بعنوان ملف حقيقي (نموذج gemodoc الحي:
 *     ```gemodoc\nfilename: نيموترون.md …```) → استدعاء write_file حقيقي —
 *     ملف .md يسلك مسار التسليم الحقيقي (بطاقة تسليم + Files + Preview) بدل
 *     «يكتبه في الشات عادي».
 *
 * الأمان: سور لا يُنتج استدعاءً يبقى محصَّنًا كما هو (توثيق/كود عادي) — لا إزالة
 * إلا لما تحوّل فعلًا إلى استدعاء.
 */

/** صيغة D: لغة السور اسم أداة (write_file / edit_file / preview_run…) */
const TOOL_LANG_RE = /^[a-z][a-z0-9]*_[a-z0-9_]+$/
/** صيغة E: أغلفة الاستدعاء الشائعة */
const ENVELOPE_LANGS = new Set(['text', 'json', 'tool', 'tool_call', 'function', 'function_call'])
/** صيغة F: ترويسة ملف في أول سطر من الجسم — filename/file فقط؛ `path:` وسطة صيغة D
 *  وليست ترويسة ملف، وإلا لالتهم F وسطتي path/content في سور write_file وقصّها خطأً */
const FILENAME_HEADER_RE = /^(?:filename|file)\s*:\s*(.+)$/i

/** عنوان ملف حقيقي: بلا فراغات، ينتهي بامتداد قصير — يقبل العربية و Unicode
 *  (لقطة الإنتاج: filename: نيموترون.md) */
const isFilePathToken = (value: string): boolean =>
  value.length > 0 && value.length <= 200 && !/\s/.test(value) && /\.[A-Za-z0-9]{1,8}$/.test(value)

const buildFenceCall = (name: string, args: Record<string, unknown> | string): AgentToolCall => {
  textCallSeq += 1
  return {
    id: `textcall_${Date.now()}_${textCallSeq}`,
    name,
    arguments: typeof args === 'string' ? args : JSON.stringify(args),
  }
}

/** اقتباس مكتمل القوس (سطر واحد أو ممتد على أسطر) */
const quotedComplete = (raw: string, quote: '"' | "'"): boolean => {
  let escaped = false
  for (let i = 1; i < raw.length; i += 1) {
    const char = raw[i]
    if (quote === '"' && escaped) {
      escaped = false
      continue
    }
    if (quote === '"' && char === '\\') {
      escaped = true
      continue
    }
    if (char === quote) {
      return true
    }
  }
  return false
}

const stripQuotes = (raw: string, quote: '"' | "'"): string => {
  const inner = raw.length >= 2 && raw.endsWith(quote) ? raw.slice(1, -1) : raw.slice(1)
  return quote === '"' ? inner : inner.replace(/''/g, "'")
}

/** إلغاء تهريب JSON داخل قيمة مقتبسة (\n \t \" \\ \uXXXX) */
const unescapeQuoted = (raw: string): string =>
  raw.replace(/\\u([0-9a-fA-F]{4})|\\(.)/g, (_match, hex: string | undefined, char: string | undefined) => {
    if (hex !== undefined) {
      return String.fromCharCode(Number.parseInt(hex, 16))
    }
    switch (char) {
      case 'n':
        return '\n'
      case 't':
        return '\t'
      case 'r':
        return '\r'
      default:
        return char ?? ''
    }
  })

/** أقواس JSON متوازنة في نص خام (سطور متعددة، خارج الاقتباسات) */
const balancedComplete = (raw: string): boolean => {
  let depth = 0
  let inString = false
  let escaped = false
  for (const char of raw) {
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (char === '\\') {
        escaped = true
      } else if (char === '"') {
        inString = false
      }
      continue
    }
    if (char === '"') {
      inString = true
    } else if (char === '{' || char === '[') {
      depth += 1
    } else if (char === '}' || char === ']') {
      depth -= 1
      if (depth <= 0) {
        return true
      }
    }
  }
  return false
}

/**
 * محلّل وسائط YAML-ish متسامح لجسم سور الأداة:
 * `path: x` / `content: "…"` (اقتباس يمتد سطورًا مع تهريب JSON) / `arguments: {…}`
 * / block scalar `|` أو `>` (أسطر مزاحة أعمق). يعيد null عند لا وسائط على الإطلاق.
 */
const parseToolFenceArgs = (body: string): Record<string, unknown> | null => {
  const lines = body.replace(/\r\n?/g, '\n').split('\n')
  const args: Record<string, unknown> = {}
  let index = 0
  while (index < lines.length) {
    const match = /^([A-Za-z_][A-Za-z0-9_.-]{0,63})\s*:\s?(.*)$/.exec(lines[index] ?? '')
    if (!match) {
      index += 1
      continue
    }
    const key = match[1]
    const rest = match[2] ?? ''
    index += 1
    const trimmedRest = rest.trim()
    // block scalar «|» / «>» — الأسطر المزاحة أعمق حتى أول سطر غير مزاح
    if (/^[|>][-+]?$/.test(trimmedRest)) {
      const parts: string[] = []
      while (index < lines.length && (/^\s+\S/.test(lines[index] ?? '') || (lines[index] ?? '') === '')) {
        parts.push((lines[index] ?? '').replace(/^\s{2,}/, ''))
        index += 1
      }
      while (parts.length > 0 && parts.at(-1) === '') {
        parts.pop()
      }
      args[key] = parts.join('\n')
      continue
    }
    const quote = rest.charAt(0)
    if (quote === '"' || quote === "'") {
      let raw = rest
      while (!quotedComplete(raw, quote) && index < lines.length) {
        raw += `\n${lines[index] ?? ''}`
        index += 1
      }
      const inner = stripQuotes(raw, quote)
      args[key] = quote === '"' ? unescapeQuoted(inner) : inner
      continue
    }
    if (/^[{[]/.test(trimmedRest)) {
      let raw = rest
      while (!balancedComplete(raw) && index < lines.length) {
        raw += `\n${lines[index] ?? ''}`
        index += 1
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(raw)
      } catch {
        const repaired = repairModelJson(raw)
        parsed = repaired !== undefined ? repaired : raw
      }
      args[key] = parsed
      continue
    }
    if (trimmedRest !== '') {
      args[key] = trimmedRest
    }
  }
  return Object.keys(args).length > 0 ? args : null
}

/** صيغة D/E/F: محاولة تحويل سور مُعلَّم إلى استدعاء (أو null — يبقى سورًا عاديًا) */
const parseLabeledFenceCall = (lang: string, body: string): AgentToolCall | null => {
  const language = lang.trim().toLowerCase()
  if (!language) {
    return null
  }
  // صيغة F أولًا — ترويسة filename:/path: في أول سطر الجسم (نموذج gemodoc الحي)
  // تسبق كل شيء: حتى سور «md» عادي بترويسة filename هو نية تسليم ملف لا توثيق.
  const firstLineEnd = body.indexOf('\n')
  const firstLine = firstLineEnd === -1 ? body : body.slice(0, firstLineEnd)
  const headerMatch = FILENAME_HEADER_RE.exec(firstLine)
  if (headerMatch && firstLineEnd !== -1) {
    const path = headerMatch[1].trim().replace(/^["']+|["']+$/g, '')
    if (isFilePathToken(path)) {
      const content = body.slice(firstLineEnd + 1).replace(/\n$/, '')
      if (content.trim()) {
        return buildFenceCall('write_file', {
          path,
          content,
        })
      }
    }
  }
  // صيغة D — لغة السور اسم أداة snake_case، الجسم وسائط key: value
  if (TOOL_LANG_RE.test(language)) {
    const args = parseToolFenceArgs(body)
    if (args !== null) {
      return buildFenceCall(language, args)
    }
    return null
  }
  // صيغة E — غلاف استدعاء داخل سور نص/JSON: {"name":…,"arguments":…} أو name:/arguments:
  if (ENVELOPE_LANGS.has(language)) {
    const openIndex = body.indexOf('{')
    if (openIndex !== -1) {
      const json = extractBalancedJson(body, openIndex)
      if (json) {
        let parsed: { name?: unknown; arguments?: unknown } | undefined
        try {
          parsed = JSON.parse(json) as { name?: unknown; arguments?: unknown }
        } catch {
          const repaired = repairModelJson(json)
          parsed =
            repaired && typeof repaired === 'object' && !Array.isArray(repaired)
              ? (repaired as { name?: unknown; arguments?: unknown })
              : undefined
        }
        const name = typeof parsed?.name === 'string' ? parsed.name.trim() : ''
        if (name) {
          const args =
            typeof parsed?.arguments === 'string'
              ? parsed.arguments
              : JSON.stringify(parsed?.arguments ?? {})
          return buildFenceCall(name, args)
        }
      }
    }
    const args = parseToolFenceArgs(body)
    if (args !== null && typeof args.name === 'string' && String(args.name).trim()) {
      const { name, ...rest } = args
      return buildFenceCall(String(name).trim(), Object.keys(rest).length > 0 ? rest : {})
    }
    // لقطة الإنتاج: ```text / ```function يحمل path:/content: بلا ظرف name —
    // نية write_file صريحة (سطرا path و content معًا) → استدعاء حقيقي بدل تسرب خام.
    if (
      args !== null &&
      language !== 'json' &&
      typeof args.path === 'string' &&
      isFilePathToken(String(args.path)) &&
      typeof args.content === 'string' &&
      String(args.content).trim()
    ) {
      return buildFenceCall('write_file', { path: args.path, content: args.content })
    }
  }
  return null
}

/** أسوار كود: المحتوى داخل ``` أو ~~~ مثال/توثيق */
const FENCE_RE = /(?:```|~~~)[^\n]*\n[\s\S]*?(?:(?:```|~~~)|$)/g

/**
 * v1.24.3: تفرقة السور العارية عن المُعلَّمة. السور المُعلَّم (```html) توثيق —
 * محصَّن تمامًا **إلا إذا حوّله صيغة D/E/F إلى استدعاء حقيقي** (v1.58.0 — لغة
 * السور اسم أداة / غلاف استدعاء / ترويسة filename). السور العاري (``` بلا لغة)
 * الذي يحتوي علامات استدعاء أدوات هو «اقتباس تسريب» حي — يُفحص ويُنظَّف بالكامل.
 */
type Segment = { code: boolean; bareFence: boolean; text: string; start: number; lang?: string }

/** تقسيم النص إلى مقاطع (كود/نثر) مع إحداثياتها المطلقة */
const splitByFences = (text: string): Segment[] => {
  const segments: Segment[] = []
  let last = 0
  for (const match of text.matchAll(FENCE_RE)) {
    const opening = (match[0] ?? '').split('\n')[0] ?? ''
    const bareFence = /^(```|~~~)\s*$/.test(opening)
    const lang = opening.replace(/^(```|~~~)\s*/, '').trim().split(/\s+/)[0] ?? ''
    if (match.index > last) {
      segments.push({ code: false, bareFence: false, text: text.slice(last, match.index), start: last })
    }
    segments.push({ code: true, bareFence, text: match[0], start: match.index ?? 0, lang })
    last = (match.index ?? 0) + match[0].length
  }
  if (last < text.length) {
    segments.push({ code: false, bareFence: false, text: text.slice(last), start: last })
  }
  return segments.length > 0 ? segments : [{ code: false, bareFence: false, text, start: 0 }]
}

/** قيمة الوسم النصية → JSON حقيقي إن كانت كائن/مصفوفة صالحة، وإلا سلسلة كما هي */
const coerceParameterValue = (raw: string): unknown => {
  const value = raw.trim()
  if (/^[{[]/.test(value)) {
    try {
      return JSON.parse(value) as unknown
    } catch {
      // v1.24.3: JSON معطوب بنمط النموذج (اقتباسات داخلية غير مرقأة) — إصلاح متسامح
      const repaired = repairModelJson(value)
      if (repaired !== undefined && typeof repaired === 'object' && repaired !== null) {
        return repaired
      }
      /* ليست JSON قابلة للإصلاح — تبقى سلسلة */
    }
  }
  return raw
}

/** استخراج معاملات الصيغة A → JSON arguments نصي */
const parseFunctionParams = (body: string): string => {
  const params: Record<string, unknown> = {}
  for (const match of body.matchAll(PARAM_RE)) {
    const key = (match[1] ?? '').trim()
    if (key) {
      params[key] = coerceParameterValue(match[2] ?? '')
    }
  }
  return JSON.stringify(params)
}

/** استخراج JSON متوازن الأقواس (تقفز غير الجشعة فوق التداخل) من بداية position */
const extractBalancedJson = (text: string, openIndex: number): string | null => {
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = openIndex; i < text.length; i += 1) {
    const char = text[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (char === '\\') {
        escaped = true
      } else if (char === '"') {
        inString = false
      }
      continue
    }
    if (char === '"') {
      inString = true
    } else if (char === '{') {
      depth += 1
    } else if (char === '}') {
      depth -= 1
      if (depth === 0) {
        return text.slice(openIndex, i + 1)
      }
    }
  }
  return null
}

let textCallSeq = 0

export type TextToolCallScan = {
  /** الاستدعاءات المستخرجة (جاهزة لمسار التنفيذ المنظَّم) */
  calls: AgentToolCall[]
  /** النص بعد إزالة مناطق الاستدعاء الخام (الأسوار تُحفظ كما هي) */
  cleaned: string
}

/** خيارات الفحص: fenceTools=false (شات بلا أدوات معروضة) يُبقي أسوار D/E/F
 *  ظاهرة كما هي — لا يُحذف محتوى المستخدم ولا يُنفَّذ شيء (سلوك ما قبل v1.58.0) */
type ScanOptions = { fenceTools?: boolean }

/**
 * الفحص الوحيد: استخراج الاستدعاءات النصية من الردّ + تنظيف الردّ من العلامات.
 * لا شيء يُنفَّذ هنا — النتيجة تُمرَّر للمستهلك (حلقة الوكيل) ليقرر التنفيذ.
 */
export const scanTextToolCalls = (text: string, options?: ScanOptions): TextToolCallScan => {
  const fenceTools = options?.fenceTools !== false
  const calls: AgentToolCall[] = []
  const regions: [number, number][] = []
  for (const segment of splitByFences(text)) {
    // v1.58.0: السور المُعلَّم لم يعد محصَّنًا بلا شروط — صيغ D/E/F تفحصه أولًا:
    // لغة اسم أداة / غلاف استدعاء / ترويسة filename → استدعاء حقيقي يُزال سوره
    // بالكامل من الردّ الظاهر (لقطة الإنتاج: ```write_file و```gemodoc خامًا).
    // ما لم يتحوّل إلى استدعاء يبقى توثيقًا محصَّنًا كما كان.
    if (segment.code && !segment.bareFence) {
      if (fenceTools) {
        const fenceBody = segment.text.replace(/^(```|~~~)[^\n]*\n/, '').replace(/(?:```|~~~)\s*$/, '')
        const fenceCall = parseLabeledFenceCall(segment.lang ?? '', fenceBody)
        if (fenceCall) {
          calls.push(fenceCall)
          regions.push([segment.start, segment.start + segment.text.length])
        }
      }
      continue
    }
    const callsBeforeSegment = calls.length
    // الصيغة B أولًا (JSON) — ثم الصيغة A (function=/parameter=) على المتبقي
    const consumed = new Set<[number, number]>()
    for (const match of segment.text.matchAll(/\s*(?=\{)/gi)) {
      const openIndex = (match.index ?? 0) + match[0].length
      const json = extractBalancedJson(segment.text, openIndex)
      if (!json) {
        continue
      }
      // v1.24.3: JSON معطوب بنمط النموذج (اقتباسات داخلية غير مرقأة في محتوى
      // write_file) — الإصلاح المتسامح يكسر حلقة الرفض/الصدى من جذرها
      let parsed: { name?: unknown; arguments?: unknown } | undefined
      try {
        parsed = JSON.parse(json) as { name?: unknown; arguments?: unknown }
      } catch {
        const repaired = repairModelJson(json)
        parsed =
          repaired && typeof repaired === 'object' && !Array.isArray(repaired)
            ? (repaired as { name?: unknown; arguments?: unknown })
            : undefined
      }
      if (!parsed) {
        continue
      }
      const name = typeof parsed.name === 'string' ? parsed.name.trim() : ''
      if (!name) {
        continue
      }
      // v1.24.3: حارس التكرار — مطابقة عرض صفري لنفس القوس (أو JSON متداخل
      // سبق استخراجه) لا تدفع الاستدعاء مرتين: التداخل مع أي منطقة مكتشفة يُتخطى
      const startHere = match.index ?? 0
      const endHere = openIndex + json.length
      if (regions.some(([rStart, rEnd]) => startHere < rEnd && rStart < endHere)) {
        continue
      }
        const args =
          typeof parsed.arguments === 'string'
            ? parsed.arguments
            : JSON.stringify(parsed.arguments ?? {})
        textCallSeq += 1
        calls.push({ id: `textcall_${Date.now()}_${textCallSeq}`, name, arguments: args })
        const end = openIndex + json.length
        consumed.add([match.index ?? 0, end])
        regions.push([segment.start + (match.index ?? 0), segment.start + end])
    }
    for (const match of segment.text.matchAll(FUNC_CALL_RE)) {
      const start = match.index ?? 0
      const end = start + match[0].length
      const overlapping = [...consumed].some(([cStart, cEnd]) => start < cEnd && cStart < end)
      if (overlapping) {
        continue
      }
      const name = (match[1] ?? '').trim()
      if (!name) {
        continue
      }
      textCallSeq += 1
      calls.push({
        id: `textcall_${Date.now()}_${textCallSeq}`,
        name,
        arguments: parseFunctionParams(match[2] ?? ''),
      })
      consumed.add([start, end])
      regions.push([segment.start + start, segment.start + end])
    }
    // الصيغة C: <function=NAME> عارية بلا غلاف — آخر أولوية (كل ما استهلكته A/B يُستثنى)
    for (const match of segment.text.matchAll(BARE_FUNC_RE)) {
      const start = match.index ?? 0
      const end = start + match[0].length
      const overlapping = [...consumed].some(([cStart, cEnd]) => start < cEnd && cStart < end)
      if (overlapping) {
        continue
      }
      const name = (match[1] ?? '').trim()
      // إثبات استدعاء حقيقي: وجود وسوم معاملات — نثر عادي يذكر <function=x> بلا
      // معاملات يُترك كما هو (لا تنفيذ، لا إزالة نص المستخدم)
      if (!looksLikeToolName(name) || !/<parameter=/i.test(match[2] ?? '')) {
        continue
      }
      textCallSeq += 1
      calls.push({
        id: `textcall_${Date.now()}_${textCallSeq}`,
        name,
        arguments: parseFunctionParams(match[2] ?? ''),
      })
      regions.push([segment.start + start, segment.start + end])
    }
    // v1.24.3: سور عاري أفرَد استدعاءات حقيقية = اقتباس تسريب كامل — يُزال
    // بأسواره (لا يبقى قشرة سور فارغة في الردّ الظاهر)
    if (segment.code && segment.bareFence && calls.length > callsBeforeSegment) {
      regions.push([segment.start, segment.start + segment.text.length])
    }
  }
  // التنظيف: إزالة المناطق المكتشفة فقط (نثر الاستدعاء) — كل ما عداه يبقى حرفيًا
  let cleaned = text
  if (regions.length > 0) {
    let result = ''
    let cursor = 0
    for (const [start, end] of [...regions].sort((a, b) => a[0] - b[0])) {
      if (start < cursor) {
        continue
      }
      result += text.slice(cursor, start)
      cursor = end
    }
    result += text.slice(cursor)
    // فواصل ذيل متسربة بعد الإزالة (مسافات/أسطر فارغة قبل نهاية الردّ)
    cleaned = result.replace(/\n{3,}$/, '\n\n')
  }
  return { calls, cleaned }
}
