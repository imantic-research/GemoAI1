import { useTranslate } from '../../i18n/index.js'
import { useRef } from 'react'
import clsx from 'clsx'
import type { MessageVersions } from '../../services/chat/branches.js'
import styles from './BranchSwitcher.module.css'

export type { MessageVersions } from '../../services/chat/branches.js'
export type SelectMessageVersion = (messageId: string, anchorTop: number) => void

const Chevron = ({ direction }: { direction: 'left' | 'right' }) => (
  <svg viewBox="0 0 12 12" width={11} height={11} fill="none" aria-hidden>
    {direction === 'left' ? (
      <path
        d="M7.8 2.4L4.2 6l3.6 3.6"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    ) : (
      <path
        d="M4.2 2.4L7.8 6l-3.6 3.6"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    )}
  </svg>
)

/**
 * 消息版本切换（v9.6.3 重设计）：单一紧凑胶囊「‹ 1/2 ›」——
 * ChatGPT / Claude 同款语言：极简、低对比、悬停才浮现控制感；
 * 不再是两个独立图标按钮 + 大字号计数（旧版显得笨重零散）。
 * 键盘可达（左右箭头按钮），禁用态安静弱化。
 */
export const BranchSwitcher = ({
  versions,
  disabled,
  onSelect,
}: {
  versions: MessageVersions
  disabled: boolean
  onSelect: SelectMessageVersion
}) => {
  const t = useTranslate()
  const anchorRef = useRef<HTMLDivElement>(null)
  const { ids, index } = versions
  const select = (messageId: string) => {
    if (anchorRef.current) {
      onSelect(messageId, anchorRef.current.getBoundingClientRect().top)
    }
  }
  if (ids.length <= 1) {
    return null
  }
  const prevDisabled = disabled || index <= 0
  const nextDisabled = disabled || index >= ids.length - 1
  return (
    <div
      ref={anchorRef}
      className={styles.switcher}
      aria-label={t('messageVersions')}
      data-message-version={ids[index]}
    >
      <button
        type="button"
        className={clsx(styles.nav, prevDisabled && styles.navDisabled)}
        aria-label={t('previousVersion')}
        disabled={prevDisabled}
        onClick={() => select(ids[index - 1])}
      >
        <Chevron direction="left" />
      </button>
      <span className={styles.count}>
        {index + 1}/{ids.length}
      </span>
      <button
        type="button"
        className={clsx(styles.nav, nextDisabled && styles.navDisabled)}
        aria-label={t('nextVersion')}
        disabled={nextDisabled}
        onClick={() => select(ids[index + 1])}
      >
        <Chevron direction="right" />
      </button>
    </div>
  )
}
