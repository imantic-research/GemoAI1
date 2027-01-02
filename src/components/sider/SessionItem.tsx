import clsx from 'clsx'
import { memo, useEffect, useRef, useState } from 'react'
import { CheckSquare, MoreHorizontal, Pencil, Trash2 } from 'lucide-react'
import { useTranslate } from '../../i18n/index.js'
import { renameSession, selectSession } from '../../services/chat/store/index.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { IconButton } from '../base/IconButton.js'
import { Menu } from '../base/Menu.js'
import { closeMobileSider } from './mobileSiderState.js'
import styles from './SessionItem.module.css'

const LONG_PRESS_MS = 450
const LONG_PRESS_MOVE_PX = 8

export const SessionItem = memo(function SessionItem({
  session,
  active,
  selecting,
  selected,
  onToggleSelect,
  onLongPress,
  onDelete,
}: {
  session: SessionSummary
  active: boolean
  selecting?: boolean
  selected?: boolean
  onToggleSelect?: (id: string) => void
  onLongPress?: (id: string) => void
  onDelete: () => void
}) {
  const t = useTranslate()
  const [editing, setEditing] = useState(false)
  const [pressing, setPressing] = useState(false)
  const timerRef = useRef<number | null>(null)
  const startPosRef = useRef<{ x: number; y: number } | null>(null)
  const longPressedRef = useRef(false)
  const displayTitle = session.title || t('untitledChat')

  const cancelLongPress = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    startPosRef.current = null
    setPressing(false)
  }

  useEffect(() => cancelLongPress, [])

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
      className={clsx(
        styles.item,
        active && !selecting && styles.active,
        pressing && !selecting && styles.pressing,
        selecting && styles.itemSelecting,
        selecting && selected && styles.selected
      )}
      onPointerDown={(event) => {
        if (selecting || !onLongPress || event.button > 0) {
          return
        }
        longPressedRef.current = false
        startPosRef.current = { x: event.clientX, y: event.clientY }
        setPressing(true)
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null
          startPosRef.current = null
          setPressing(false)
          longPressedRef.current = true
          if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
            navigator.vibrate(12)
          }
          onLongPress(session.id)
        }, LONG_PRESS_MS)
      }}
      onPointerMove={(event) => {
        const start = startPosRef.current
        if (!start) return
        if (
          Math.abs(event.clientX - start.x) > LONG_PRESS_MOVE_PX ||
          Math.abs(event.clientY - start.y) > LONG_PRESS_MOVE_PX
        ) {
          cancelLongPress()
        }
      }}
      onPointerUp={cancelLongPress}
      onPointerCancel={cancelLongPress}
      onPointerLeave={cancelLongPress}
      onContextMenu={(event) => {
        if (pressing || longPressedRef.current) {
          event.preventDefault()
        }
      }}
      onClick={() => {
        if (longPressedRef.current) {
          longPressedRef.current = false
          return
        }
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
      <div className={styles.title} dir="auto" title={displayTitle}>
        {displayTitle}
      </div>
      {!selecting ? (
        <div
          className={styles.action}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <Menu
            options={[
              {
                key: 'rename',
                label: t('sessionItemMenuRenameOption'),
                icon: <Pencil size={15} strokeWidth={1.65} />,
                onSelect: () => setEditing(true),
              },
              ...(onLongPress
                ? [
                    {
                      key: 'select',
                      label: t('selectChats'),
                      icon: <CheckSquare size={15} strokeWidth={1.65} />,
                      onSelect: () => onLongPress(session.id),
                    },
                  ]
                : []),
              {
                key: 'delete',
                label: t('delete'),
                icon: <Trash2 size={15} strokeWidth={1.65} />,
                danger: true,
                onSelect: onDelete,
              },
            ]}
          >
            {({ toggle }) => (
              <IconButton
                icon={<MoreHorizontal size={16} strokeWidth={1.7} />}
                aria-label={t('more')}
                onClick={toggle}
              />
            )}
          </Menu>
        </div>
      ) : null}
    </div>
  )
})
