import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import { FlaskConicalIcon } from '../base/lucideMood.js'
import { useTranslate } from '../../i18n/index.js'
import { useDismiss } from '../base/anchored.js'
import type { Skill } from '../../services/integrations/store.js'
import styles from './SkillSlash.module.css'

/**
 * Slash Skills — v0.7.4 من الجذور:
 *
 * كتابة «/» في صندوق الإرسال (بداية النص أو بعد مسافة) تفتح لوحة المهارات
 * المفعّلة فقط — فلترة حية بما يُكتب بعد الشرطة، تنقّل بالأسهم، Enter/Tab
 * للتثبيت، Esc للإغلاق. اختيار مهارة يزيل نص «/…» ويثبّت شريحة المهارة في
 * صندوق الإرسال (نفس مسار «Try skill») فتظهر وتذهب مع الرسالة.
 *
 * اللوحة بلغة تصميم لوحة الأدوات نفسها (300px، صف أيقونة + اسم + وصف
 * بسطر واحد، ظهور متدرّج) — دقيقة وحديثة، لا شيء زائد.
 */

export type SlashState = { query: string; start: number; end: number } | null

/** يلتقط «/…» عند بداية كلمة فقط (بداية النص أو بعد فراغ/سطر جديد) —
 *  روابط مثل https:// أو كسور مثل 3/4 لا تفتح اللوحة إطلاقاً. */
export const readSlashState = (text: string, caret: number): SlashState => {
  if (caret === 0) {
    return null
  }
  const before = text.slice(0, caret)
  const match = /(?:^|[\s])\/([a-zA-Z0-9\u0600-\u06FF _-]*)$/.exec(before)
  if (!match) {
    return null
  }
  return { query: match[1], start: caret - match[1].length - 1, end: caret }
}

/** المفعّلة أولاً، ثم فلترة بالاسم — المطابقة من البداية تتقدم علىIncludes. */
export const filterSkills = (skills: Skill[], query: string): Skill[] => {
  const q = query.trim().toLowerCase()
  if (!q) {
    return skills
  }
  const starts = skills.filter((skill) => skill.name.toLowerCase().startsWith(q))
  const includes = skills.filter(
    (skill) => !skill.name.toLowerCase().startsWith(q) && skill.name.toLowerCase().includes(q)
  )
  return [...starts, ...includes]
}

export const useSlashIndex = (count: number): [number, (index: number) => void] => {
  const [index, setIndex] = useState(0)
  useEffect(() => {
    setIndex(0)
  }, [count])
  const clamp = (next: number) => setIndex(Math.max(0, Math.min(count - 1, next)))
  return [Math.min(index, Math.max(0, count - 1)), clamp]
}

export const SkillSlashPalette = ({
  skills,
  activeIndex,
  position,
  closing = false,
  onHover,
  onSelect,
  onClose,
}: {
  skills: Skill[]
  activeIndex: number
  position: { bottom: number; left: number; width?: number } | null
  closing?: boolean
  onHover: (index: number) => void
  onSelect: (skill: Skill) => void
  onClose: () => void
}) => {
  const t = useTranslate()
  const paletteRef = useRef<HTMLDivElement>(null)
  useDismiss(true, [paletteRef], onClose, { captureEscape: false })
  if (position === null || skills.length === 0) {
    return null
  }
  return createPortal(
    <div
      ref={paletteRef}
      className={clsx(styles.palette, closing && styles.paletteClosing)}
      style={{ left: position.left, bottom: position.bottom, width: position.width }}
      role="listbox"
      aria-label={t('slashSkillsLabel')}
    >
      {skills.map((skill, index) => (
        <button
          key={skill.id}
          type="button"
          role="option"
          aria-selected={index === activeIndex}
          className={clsx(styles.skillRow, index === activeIndex && styles.skillRowActive)}
          style={{ animationDelay: `${40 + index * 28}ms` }}
          onMouseEnter={() => onHover(index)}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onSelect(skill)}
        >
          <span className={styles.skillIcon} aria-hidden>
            <FlaskConicalIcon size={18} strokeWidth={1.6} />
          </span>
          <span className={styles.skillText}>
            <span className={styles.skillName} dir="auto">{skill.name}</span>
            {skill.description ? (
              <span className={styles.skillDesc} dir="auto">{skill.description}</span>
            ) : null}
          </span>
        </button>
      ))}
    </div>,
    document.body
  )
}
