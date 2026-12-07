import clsx from 'clsx'
import { memo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { IconEditOutline16, IconEllipsisOutline16, IconTrashOutline16 } from '../base/icons.js'
import { renameSession, selectSession } from '../../services/chat/store/index.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { IconButton } from '../base/IconButton.js'
import { Menu } from '../base/Menu.js'
import { closeMobileSider } from './mobileSiderState.js'
import styles from './SessionItem.module.css'

export const SessionItem = memo(function SessionItem({
  session,
  active,
  selecting,
  selected,
  onToggleSelect,
  onDelete,
}: {
  session: SessionSummary
  active: boolean
  /** 多选模式：点击切换勾选，不再打开会话 */
  selecting?: boolean
  selected?: boolean
  onToggleSelect?: (id: string) => void
  onDelete: () => void
}) {
  const t = useTranslate()
  const [editing, setEditing] = useState(false)
  const displayTitle = session.title || t('untitledChat')

  if (editing) {
    const finish = (title: string) => {
      setEditing(false)
      if (title.trim() && title.trim() !== displayTitle) {
        renameSession(session.id, title.trim())
      }
    }
    return (
      <input
        className={styles.renameInput}
        defaultValue={displayTitle}
        dir="auto"
        autoFocus
        onFocus={(event) => event.target.select()}
        onBlur={(event) => finish(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            finish(event.currentTarget.value)
          } else if (event.key === 'Escape') {
            setEditing(false)
          }
        }}
      />
    )
  }

  return (
    <div
      className={clsx(styles.item, active && !selecting && styles.active, selected && styles.selected)}
      onClick={() => {
        if (selecting) {
          onToggleSelect?.(session.id)
        } else {
          selectSession(session.id)
          closeMobileSider()
        }
      }}
      role={selecting ? 'checkbox' : undefined}
      aria-checked={selecting ? selected : undefined}
    >
      {selecting ? (
        <span className={clsx(styles.checkbox, selected && styles.checkboxChecked)} aria-hidden>
          {selected ? (
            <svg viewBox="0 0 12 12">
              <path
                d="M2.6 6.4l2.2 2.2 4.6-5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          ) : null}
        </span>
      ) : session.mode === 'agent' ? (
        /* 智能体会话：小机器人徽记（描边 1.4 与侧栏导航图标族一致；不再用化身图片） */
        <span className={styles.agentBadge} aria-hidden>
          <svg viewBox="0 0 16 16" fill="none">
            <rect x="3.4" y="4.4" width="9.2" height="6.6" rx="1.8" stroke="currentColor" strokeWidth="1.4" />
            <circle cx="6.4" cy="7.7" r="0.9" fill="currentColor" />
            <circle cx="9.6" cy="7.7" r="0.9" fill="currentColor" />
            <path d="M8 11v1.6M5.6 14h4.8" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" />
          </svg>
        </span>
      ) : null}
      {/* 标题单行截断（overflow:hidden + ellipsis，绝不撑出横向滚动）；
          dir=auto 让阿拉伯语等 RTL 名称自动右起排版，省略号落在正确的阅读一侧；
          原生 title 兜底被截断的全文（悬停/长按可读）。 */}
      <div className={styles.title} dir="auto" title={displayTitle}>
        {displayTitle}
      </div>
      {!selecting ? (
        <div className={styles.action} onClick={(event) => event.stopPropagation()}>
          <Menu
            options={[
              {
                key: 'rename',
                label: t('sessionItemMenuRenameOption'),
                icon: <IconEditOutline16 />,
                onSelect: () => setEditing(true),
              },
              {
                key: 'delete',
                label: t('delete'),
                icon: <IconTrashOutline16 />,
                danger: true,
                onSelect: onDelete,
              },
            ]}
          >
            {({ toggle }) => (
              <IconButton icon={<IconEllipsisOutline16 />} aria-label={t('more')} onClick={toggle} />
            )}
          </Menu>
        </div>
      ) : null}
    </div>
  )
})
