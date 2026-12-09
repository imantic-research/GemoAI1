import type { ComponentType, SVGProps } from 'react'
import { useSettings, type IconMood } from '../../services/settings.js'
import { DuotoneIcon } from './duotoneIcons.js'

/**
 * v0.7.1 — Icon mood UI (أمر المستخدم): زر في General يبدّل منظومة الأيقونات
 * كاملة بين «Stable mood UI» (الأيقونات الحالية) و«Beta mood UI» (Streamline
 * Freehand Duotone) — بتنسيق واحد في الشات وأزرار الإدخال وكل الصفحات.
 *
 * • useIconMood() — يقرأ التفضيل من متجر الإعدادات (يتفاعل فوراً مع الزر).
 * • makeMoodIcon(Stable, duotoneName, size) — يغلّف أيقونة مستقرة بمقابلها
 *   الـDuotone: نفس العقد (بلا props أو مع SVGProps) — كل مواضع الاستخدام
 *   الحالية تتحول تلقائياً بلا أي تعديل عليها.
 */

export const useIconMood = (): IconMood => useSettings((state) => state.iconMood)

/** props الأيقونات المدمجة: كلها بلا معاملات — النمط المستقر يُعاد كما هو */
type StableIcon = ComponentType<Record<string, never>>

/** يغلّف أيقونة مستقرة (بلا props) بمقابلها الـDuotone */
export const makeMoodIcon = (Stable: StableIcon, duotoneName: string, size: number) => {
  function MoodIcon() {
    const mood = useIconMood()
    if (mood === 'beta') {
      return <DuotoneIcon name={duotoneName} size={size} />
    }
    return <Stable />
  }
  return MoodIcon
}

/** يغلّف أيقونة مستقرة تقبل SVGProps (MessageCircleIcon، FlaskConicalIcon…) —
 *  المقابل الـDuotone يرث size/className من النداء نفسه ويُدعم بارتفاع
 *  افتراضي عند غيابه. */
export const makeMoodPropsIcon = (
  Stable: ComponentType<SVGProps<SVGSVGElement>>,
  duotoneName: string,
  fallbackSize = 16
) => {
  function MoodIcon(props: SVGProps<SVGSVGElement>) {
    const mood = useIconMood()
    if (mood === 'beta') {
      const { width, size, ...rest } = props as SVGProps<SVGSVGElement> & { size?: number }
      const resolved = (size as number | undefined) ?? (width as number | undefined) ?? fallbackSize
      return <DuotoneIcon name={duotoneName} size={resolved} {...rest} />
    }
    return <Stable {...props} />
  }
  return MoodIcon
}
