import { Fragment, type CSSProperties, type ElementType, type HTMLAttributes } from 'react'
import clsx from 'clsx'
import styles from './text-generate-effect.module.css'

/**
 * Text Generate Effect — from-the-roots rebuild (v0.7.4).
 *
 * النص يظهر كلمةً كلمة: كل كلمة تنبثق من شفافية 0 + ضبابية 3px + صعود 3px،
 * بمدة 0.28s وتتابع 0.04s بين كل كلمة والتي تليها (v0.7.9: السرعة
 * 0.4s→0.28s بأمر «سرّعه» — الرسم نفسه بلا تغيير). الحركة تتغذى من مخرجات
 * النموذج مباشرة: كل كلمة تظهر لحظة وصولها، بلا مؤقّت تمهيد اصطناعي.
 *
 * تطبيق CSS خالص (بدون framer-motion) بنفس ناتج الحركة حرفياً، والألوان
 * وراثية من الثيم (currentColor) فتتكامل مع كل ثيمات التطبيق تلقائياً.
 *
 * `as` = الوسم الجذري (مثل الديمو: as="h1")، `stagger` = التتابع بالثواني،
 * `duration` = مدة ظهور الكلمة الواحدة. أثناء بث المحادثة يُستخدم صنف
 * `word` نفسه بتتابع 0 من TextContent — مصدر واحد للحركة.
 */
export type TextGenerateEffectProps = {
  as?: ElementType
  /** تتابع ظهور الكلمات بالثواني (0.04 = سرعة كتابة النماذج اللغوية). */
  stagger?: number
  /** مدة ظهور الكلمة الواحدة بالثواني. */
  duration?: number
  children: string
} & Omit<HTMLAttributes<HTMLElement>, 'children'>

export function TextGenerateEffect({
  as = 'div',
  className,
  stagger = 0.04,
  duration = 0.28,
  children,
  ...props
}: TextGenerateEffectProps) {
  const Component = as
  const words = children.split(' ')
  const maxDelay = stagger * Math.max(0, words.length - 1)

  return (
    <Component className={clsx(styles.root, className)} {...props}>
      {words.map((word, index) => (
        <Fragment key={`${index}-${word}`}>
          <span
            className={styles.word}
            style={
              {
                animationDelay: `${Math.min(index * stagger, maxDelay)}s`,
                animationDuration: `${duration}s`,
              } as CSSProperties
            }
          >
            {word}
          </span>
          {/* المسافة عقدة نصية خارج inline-block — داخلها كانت تُقصّ
              عند حافة السطر فتنهار الكلمات على بعضها. */}
          {index < words.length - 1 ? ' ' : null}
        </Fragment>
      ))}
    </Component>
  )
}

/** صنف الكلمة المتحرك — يُشارك مع بث المحادثة (تتابع 0 هناك) حتى تبقى
 *  حركة ظهور النص واحدة من الجذور في كل مكان. */
export const generateWordClass = styles.word
