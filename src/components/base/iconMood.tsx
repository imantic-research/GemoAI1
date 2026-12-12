import type { ComponentType, SVGProps } from 'react'
import { DuotoneIcon } from './duotoneIcons.js'

/**
 * v2.3 — منظومة أيقونات واحدة من الجذور (أمر «مارح تحتاج تفعلها عشان تضهر…
 * رح تصير دائماً تضهر»): مفتاح Stable/Beta أُزيل بالكامل من الإعدادات، وكل
 * مواضع الاستخدام ترسم Streamline Freehand Duotone دائماً في كل الصفحات —
 * بلا أي قراءة من متجر الإعدادات.
 *
 * • makeMoodIcon(Stable, duotoneName, size) — يغلّف أيقونة قديمة بمقابلها
 *   الـDuotone الحقيقي: نفس العقد (بلا props).
 * • makeMoodPropsIcon(Stable, duotoneName) — للأيقونات التي تقبل SVGProps
 *   (MessageCircleIcon، FlaskConicalIcon…) — المقابل يرث size/className من
 *   النداء نفسه ويُدعم بارتفاع افتراضي عند غيابه.
 */

/** props الأيقونات المدمجة: كلها بلا معاملات */
type StableIcon = ComponentType<Record<string, never>>

/** يغلّف أيقونة قديمة (بلا props) بمقابلها الـDuotone الحقيقي */
export const makeMoodIcon = (Stable: StableIcon, duotoneName: string, size: number) => {
  void Stable
  function MoodIcon() {
    return <DuotoneIcon name={duotoneName} size={size} />
  }
  return MoodIcon
}

/** يغلّف أيقونة قديمة تقبل SVGProps — المقابل الـDuotone يرث size/className
 * من النداء نفسه ويُدعم بارتفاع افتراضي عند غيابه. */
export const makeMoodPropsIcon = (
  Stable: ComponentType<SVGProps<SVGSVGElement>>,
  duotoneName: string,
  fallbackSize = 16
) => {
  void Stable
  function MoodIcon(props: SVGProps<SVGSVGElement>) {
    const { width, size, ...rest } = props as SVGProps<SVGSVGElement> & { size?: number }
    const resolved = (size as number | undefined) ?? (width as number | undefined) ?? fallbackSize
    return <DuotoneIcon name={duotoneName} size={resolved} {...rest} />
  }
  return MoodIcon
}
