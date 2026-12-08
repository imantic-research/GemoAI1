/**
 * نصوص سطر حالة Gemo — المصدر الوحيد لهذه العبارات الأربع (مواصفة المنتج):
 *
 *   Gemo Analysing 🫧
 *   Gemo Creating 🪄
 *   Gemo is typing 💬
 *   Gemo Waiting for your approval 🫶
 *
 * العبارات إنجليزية ثابتة عمدًا (microcopy خاص بالعلامة)؛ الصينية تُقرأ من
 * مفاتيح i18n الحالية داخل المكوّن، وبقية اللغات تسقط على هذه الصياغة.
 */
export type MascotStatusId = 'analysing' | 'creating' | 'typing' | 'waiting'

export const MASCOT_STATUS_PHRASE: Record<MascotStatusId, string> = {
  analysing: 'Analysing',
  creating: 'Creating',
  typing: 'is typing',
  waiting: 'Waiting for your approval',
}
