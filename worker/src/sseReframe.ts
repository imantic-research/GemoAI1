/**
 * v2.9.1 — معيد تأطير SSE للـWorker (وحدة صرفة، بلا I/O، قابلة للاختبار).
 *
 * الجذر (P0 — تكرار النص المتداخل في الردود): proxyGemoStream كان يكتب
 * كل إطار SSE للعميل مرتين — الكتابة الخام (writer.write(value)) ثم نفس
 * الإطار معاد صياغته (data: {translated}\n\n) — فكانت كل دلتا نصية تصل
 * مكررة متداخلة («هلا فيهلا فيك! كيفك! كيف أق أقدر…») وتتشوه كتل الكود.
 *
 * هذه الوحدة تحوّل بايتات المزوّد إلى أحداث data: ناضجة، كل حدث مرة
 * واحدة فقط، بلا أي كتابة خام موازية. القواعد:
 *   1. سطر واحد = فاصل سطر حقيقي (\r\n أو \n أو \r متفرد)؛ النص الذي
 *      يلي آخر فاصل داخل الشنكة نصفُ سطر — يُحفظ في carry حتى يكتمل.
 *      (الانقسام عبر حدود الشنكات آمن: فاصل CRLF مشطوراً يعطي نفس قرار
 *      «انتهى السطر» في الشنكتين.)
 *   2. أسطر data: المتعددة لحدث واحد تُجمع بـ'\n' (مواصفة SSE).
 *   3. السطر الفارغ = فاصل حدث → إرسال ما تجمع، مرة واحدة.
 *   4. التعليقات (:) وevent:/id: لا تُمرر — الـWorker يرسل نبضاته الخاصة،
 *      وبروتوكول OpenAI-compatible يستعمل data فقط.
 *   5. EOF نظيف (end): آخر سطر ناقص الفاصل يُعامل سطراً أخيراً، ثم
 *      الحدث المعلق يُرسل مرة أخيرة (مواصفة SSE: «Once the end of the
 *      file is reached, the user agent must dispatch the event one final
 *      time»). EOF مبتور (endAbrupt): نصف السطر يُهمَل — لم يكن حدثاً
 *      يوماً — ويُرسل ما اكتمل من أسطره فقط.
 *   6. [DONE] يُمرر كما هو حرفياً — ولا يُصنَّع أبداً هنا: صنع علامة
 *      اكتمال عند انقطاع فعلي كان يخدع سياسة S6 عند العميل فيتحول رد
 *      مبتور إلى «مكتمل»، أو يظهر بث فارغ ينتهي بـ«connection interrupted»
 *      بلا سبب مفهوم.
 */

/** أقصى ما تُحتفظ به الوحدة من نصف سطر — صمام أمان ضد بث معطوب بلا فواصل. */
export const SSE_CARRY_LIMIT_CHARS = 8 * 1024 * 1024

/**
 * v2.9.1 (perf pass) — ترجمة اسم النموذج في إطار SSE واحد (دالة صرفة، بلا I/O).
 *
 * الجذر (P2 — كلفة لكل إطار): النسخة السابقة كانت تُحلّل كل إطار
 * JSON.parse ثم تُعيد بناءه JSON.stringify حتى حين لا يحمل الإطار أي
 * `model` (معظم دلتا المحتوى لا تحمله)، ثم تُعيد المقارنة داخل المُستدعي.
 * هنا: مسار سريع بلا تحليل حين يغيب المفتاح أو حين يكون الاسم صحيحاً
 * أصلاً؛ وإعادة البناء تُجرى فقط حين يتغيّر اسم فعلاً.
 */
export const translateModelFrame = (data: string, modelId: string): string => {
  if (!data || data === '[DONE]' || !data.includes('"model"')) {
    return data
  }
  try {
    const frame = JSON.parse(data) as Record<string, unknown>
    if (typeof frame.model !== 'string' || frame.model === modelId) {
      return data
    }
    frame.model = modelId
    return JSON.stringify(frame)
  } catch {
    return data
  }
}

/**
 * الحالة الحرفية للمعيد: نص ناقص من آخر شنكة (carry) وأسطر data: مجمَّعة
 * لحدث لم يُفصل بعد. الخروج دائماً مصفوفة أحمال data ناضجة — فارغة إن
 * لم ينضج حدث.
 */
export class SSEReframer {
  private carry = ''
  private dataLines: string[] = []

  /** تغذية نص مفكوكة (المرسل يمرر TextDecoder.decode(value, {stream: true})). */
  push(text: string): string[] {
    const buffer = this.carry + text
    const lines = buffer.split(/\r\n|\n|\r/)
    // العنصر الأخير يقع بعد آخر فاصل — نصف سطر ينتظر مكمله في الشنكة القادمة.
    const incomplete = lines.pop() ?? ''
    this.carry =
      incomplete.length > SSE_CARRY_LIMIT_CHARS
        ? // بث معطوب بلا فواصل — لا يعلّق الذاكرة؛ النهاية القصوى تكفي
          // لأي جسم خطأ JSON أو دلتا مشروعة.
          incomplete.slice(-SSE_CARRY_LIMIT_CHARS)
        : incomplete
    const emitted: string[] = []
    for (const line of lines) {
      const data = this.processLine(line)
      if (data !== undefined) {
        emitted.push(data)
      }
    }
    return emitted
  }

  /** EOF نظيف: آخر سطر (بلا فاصل) + الحدث المعلق — يُرسلان مرة أخيرة. */
  end(): string[] {
    const rest = this.carry
    this.carry = ''
    const emitted: string[] = []
    if (rest.length > 0) {
      const data = this.processLine(rest)
      if (data !== undefined) {
        emitted.push(data)
      }
    }
    const pending = this.flushPending()
    if (pending !== undefined) {
      emitted.push(pending)
    }
    return emitted
  }

  /** EOF مبتور (فشل قراءة): نصف السطر يُهمَل؛ المكتمل يُسلَّم كما هو. */
  endAbrupt(): string[] {
    this.carry = ''
    const pending = this.flushPending()
    return pending !== undefined ? [pending] : []
  }

  private processLine(line: string): string | undefined {
    if (line === '') {
      // فاصل حدث — أرسل ما تجمع، مرة واحدة.
      return this.flushPending()
    }
    if (line.startsWith(':')) {
      // تعليق keep-alive من المزوّد — لا يمرر.
      return undefined
    }
    const colon = line.indexOf(':')
    const field = colon === -1 ? line : line.slice(0, colon)
    const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '')
    if (field === 'data') {
      this.dataLines.push(value)
    }
    // event:/id:/حقول غير معروفة — تُهمل (بروتوكول OpenAI: data فقط).
    return undefined
  }

  private flushPending(): string | undefined {
    if (this.dataLines.length === 0) {
      return undefined
    }
    const data = this.dataLines.join('\n')
    this.dataLines = []
    return data
  }
}
