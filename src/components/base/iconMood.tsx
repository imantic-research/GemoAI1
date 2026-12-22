import type { ComponentType, SVGProps } from 'react'
import { HeroIcon, type HeroVariant } from './heroIcons.js'

/**
 * نظام أيقونات Gemo v2.4 — الغُلافان المركزيان فوق Heroicons الرسمية
 * (Tailwind Labs). لا يوجد مفتاح تفعيل ولا حالة إعدادات: كل الأيقونات
 * ترسم المسار الرسمي دائماً في كل الصفحات.
 *
 * • makeMoodIcon(name, size) — أيقونة ثابتة الحجم (بلا props).
 * • makeMoodPropsIcon(name, fallbackSize) — للأيقونات التي تقبل SVGProps:
 *   المقابل يرث size/className من النداء نفسه ويُدعم بارتفاع افتراضي
 *   عند غيابه.
 */

/** يغلّف أيقونة رسمية ثابتة الحجم (بلا props) */
export const makeMoodIcon = (name: string, size: number, variant?: HeroVariant): ComponentType<Record<string, never>> => {
  function MoodIcon() {
    return <HeroIcon name={name} size={size} variant={variant} />
  }
  return MoodIcon as ComponentType<Record<string, never>>
}

/** يغلّف أيقونة رسمية تقبل SVGProps — ترث size/className من النداء نفسه
 *  وتُدعم بارتفاع افتراضي عند غيابه. */
export const makeMoodPropsIcon = (name: string, fallbackSize = 16, variant?: HeroVariant) => {
  function MoodIcon(props: SVGProps<SVGSVGElement>) {
    const { width, size, ...rest } = props as SVGProps<SVGSVGElement> & { size?: number }
    const resolved = (size as number | undefined) ?? (width as number | undefined) ?? fallbackSize
    return <HeroIcon name={name} size={resolved} variant={variant} {...rest} />
  }
  return MoodIcon as ComponentType<SVGProps<SVGSVGElement>>
}
