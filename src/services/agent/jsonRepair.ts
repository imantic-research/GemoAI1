/**
 * v1.24.3（json repair · مُصلح JSON المتسامح — جذر حلقة الرفض/الصدى）:
 * النماذج تكتب arguments فيها أخطاء JSON شائعة، وأخطرها ما وقع في لقطة الإنتاج:
 * محتوى write_file يحتوي HTML بعلامات اقتباس داخلية غير مرقأة
 * (`"content": "<html lang="en">"`) — JSON.parse يفشل، تُرفض الأداة، تُطعم
 * رسالة الخطأ للنموذج، فيعيد «صدى» الخطأ داخل استدعاء آخر معطوب — حلقة كاملة
 * بلا أي عمل منفَّذ. هذا المُصلح يكسر الحلقة من جذورها: يصلح الأخطاء الشائعة
 * محليًا فينفَّذ الاستدعاء المقصود من المحاولة الأولى.
 *
 * يصلح (بالترتيب): علامات اقتباس ذكية → فوالدات زائدة قبل نهاية الكائن →
 * الاقتباسات الداخلية غير المرقأة داخل قيم السلاسل (آلة حالات تفرّق بين
 * اقتباس الإغلاق الحقيقي والاقتباس الداخلي ببنية ما بعده).
 */

/** علامات الاقتباس الذكية التي تفسد JSON (تُنسخ من مدخلات المستخدم/النموذج) */
const SMART_QUOTES: ReadonlyArray<readonly [string, string]> = [
  ['\u201c', '"'],
  ['\u201d', '"'],
  ['\u2018', "'"],
  ['\u2019', "'"],
]

/**
 * محاولة إصلاح JSON معطوب. يعيد القيمة المحلَّلة عند النجاح، أو undefined
 * عند استحالة الإصلاح (المستهلك يقرر الرفض الصادق).
 */
export const repairModelJson = (raw: string): unknown | undefined => {
  let text = raw.trim()
  if (!text) {
    return undefined
  }
  for (const [smart, straight] of SMART_QUOTES) {
    text = text.split(smart).join(straight)
  }
  // 1) المحاولة المباشرة (قد يكون الإصلاح اكتمل بالاقتباسات الذكية فقط)
  try {
    return JSON.parse(text) as unknown
  } catch {
    /* يتابع الإصلاحات البنيوية */
  }
  // 2) الفوالدات/الأقواس الزائدة قبل نهاية الكائن أو المصفوفة
  const deduped = text
    .replace(/,(\s*[}\]])/g, '$1')
    .replace(/([{[])\s*,/g, '$1')
  try {
    return JSON.parse(deduped) as unknown
  } catch {
    /* يتابع إلى إصلاح الاقتباسات الداخلية */
  }
  // 3) الاقتباسات الداخلية غير المرقأة داخل قيم السلاسل:
  //    نمرّ حرفًا حرفًا؛ داخل سلسلة نصية نمرّ على كل " ونجيب: إغلاق حقيقي
  //    (ما بعده بعد المسافات واحد من , : ] } أو نهاية النص) أم اقتباس داخلي
  //    (يُرقَّأ بـ\") — هي نفسها التي تُبقي lang="en" سليمًا داخل القيمة.
  let out = ''
  let inString = false
  let escaped = false
  const isStructural = (index: number): boolean => {
    let i = index
    while (i < deduped.length && /\s/.test(deduped[i])) {
      i += 1
    }
    if (i >= deduped.length) {
      return true
    }
    return ',:]}'.includes(deduped[i])
  }
  for (let i = 0; i < deduped.length; i += 1) {
    const char = deduped[i]
    if (inString) {
      if (escaped) {
        out += char
        escaped = false
        continue
      }
      if (char === '\\') {
        out += char
        escaped = true
        continue
      }
      if (char === '"') {
        if (isStructural(i + 1)) {
          inString = false
          out += char
        } else {
          // اقتباس داخلي غير مرقأ — نرقأه فيبقى جزءًا من القيمة
          out += '\\"'
        }
        continue
      }
      out += char
      continue
    }
    if (char === '"') {
      inString = true
      out += char
      continue
    }
    out += char
  }
  try {
    return JSON.parse(out) as unknown
  } catch {
    return undefined
  }
}
