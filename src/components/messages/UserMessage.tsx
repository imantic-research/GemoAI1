import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { memo, useLayoutEffect, useRef, useState } from 'react'
import { useIsMobile } from '../../app/viewport.js'
import { MaterialEditIcon } from './MaterialActionIcons.js'
import { editMessage, retryUpload } from '../../services/chat/store/index.js'
import type { UserMessage as UserMessageType } from '../../services/chat/types.js'
import { sentToolDef, SentToolMark } from './sentToolMarks.js'
import { ChevronDownIcon, FlaskConicalIcon } from '../base/lucideMood.js'
import { shouldFoldUserMessage } from './messageEnhancements.js'
import { parseTextChips, RichChip } from '../../utils/textChips.js'
import { Button } from '../base/Button.js'
import { IconButton } from '../base/IconButton.js'
import { ensureApiKey } from '../settings/settingsDialogState.js'
import {
  BranchSwitcher,
  type MessageVersions,
  type SelectMessageVersion,
} from './BranchSwitcher.js'
import { MessageFile } from './MessageFile.js'
import { CopyButton } from './CopyButton.js'
import { peekSuggestionSource } from './suggestionSource.js'
import styles from './UserMessage.module.css'

export const UserMessage = memo(function UserMessage({
  sessionId,
  message,
  retryUploadId,
  isFirst,
  isLast,
  busy,
  animate,
  versions,
  onSelectVersion,
}: {
  sessionId: string
  message: UserMessageType
  retryUploadId: string | null
  isFirst: boolean
  isLast: boolean
  busy: boolean
  animate?: boolean
  versions: MessageVersions
  onSelectVersion: SelectMessageVersion
}) {
  const t = useTranslate()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(message.content)
  const [expanded, setExpanded] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const isMobile = useIsMobile()
  const canSend = !busy && (draft.trim() !== '' || message.files.length > 0)
  const suggestionSource = peekSuggestionSource(message.content)
  const isFoldable = shouldFoldUserMessage(message.content)
  const isFolded = isFoldable && !expanded

  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (editing && textarea) {
      textarea.style.height = 'auto'
      textarea.style.height = `${Math.min(textarea.scrollHeight, 202)}px`
    }
  }, [editing, draft])

  const sendEdit = () => {
    if (canSend && ensureApiKey() && editMessage(sessionId, message.id, draft.trim())) {
      setEditing(false)
    }
  }

  return (
    <div
      data-turn-id={message.id}
      className={clsx(styles.container, isFirst && styles.isFirst, animate && styles.enter)}
    >
      {message.files.length > 0 ? (
        <div
          className={clsx(
            styles.files,
            message.files.some((file) => !file.isImage) && styles.filesWithDocuments
          )}
        >
          {message.files.map((file) => (
            <MessageFile
              key={file.id}
              file={file}
              onRetry={retryUploadId ? () => retryUpload(sessionId, retryUploadId) : null}
            />
          ))}
        </div>
      ) : null}
      {editing ? (
        <div className={styles.editor}>
          <textarea
            ref={textareaRef}
            className={styles.textarea}
            aria-label={t('editMessage')}
            autoFocus
            rows={1}
            value={draft}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) {
                return
              }
              if (event.key === 'Escape') {
                setEditing(false)
              } else if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !isMobile) {
                event.preventDefault()
                sendEdit()
              }
            }}
          />
          <div className={styles.editorActions}>
            <Button size="s" variant="outlined" onClick={() => setEditing(false)}>
              {t('cancel')}
            </Button>
            <Button size="s" disabled={!canSend} onClick={sendEdit}>
              {t('send')}
            </Button>
          </div>
        </div>
      ) : (
        <>
          {message.content ? (
            <>
            {suggestionSource ? (
              <div className={styles.sourceCaption}>
                <span className={styles.sourceCaptionText}>{suggestionSource}</span>
                <svg className={styles.sourceCaptionIcon} viewBox="0 0 24 24" fill="none" aria-hidden>
                  <path
                    d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 6 6v4"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </div>
            ) : null}
            {/* Fixed LTR bubble geometry: both English and Arabic bubbles stay on the right
               with the curved tail on the right. Inner text uses dir="auto" / unicode-bidi: plaintext
               so Arabic reads naturally inside the bubble without flipping the interface layout. */}
            <div className={styles.bubbleWrap}>
              <div className={styles.bubble}>
                {message.tools && message.tools.length > 0 ? (
                  <span className={styles.toolChipsRow}>
                    {message.tools.map((tool) => {
                      const def = sentToolDef(tool)
                      return def ? (
                        <span key={tool} className={styles.sentToolChip}>
                          <SentToolMark tool={tool} />
                          {t(def.nameKey)}
                        </span>
                      ) : null
                    })}
                  </span>
                ) : null}
                {/* v0.7.4 — شريحة المهارة المثبّتة تظهر مع الرسالة (حاوية رمادية خفيفة) */}
                {message.skill ? (
                  <span className={styles.toolChipsRow} aria-label={message.skill.name}>
                    <span className={styles.sentSkillChip}>
                      <FlaskConicalIcon size={12} strokeWidth={1.8} aria-hidden />
                      {message.skill.name}
                    </span>
                  </span>
                ) : null}
                <div className={clsx(isFolded && styles.bubbleFolded)} dir="auto">
                  <span className={styles.bubbleText} dir="auto">
                    {parseTextChips(message.content).map((segment, index) =>
                      segment.kind === 'text' ? (
                        segment.text
                      ) : (
                        <RichChip key={index} segment={segment} translucent />
                      )
                    )}
                  </span>
                  {isFolded ? <span className={styles.bubbleFade} aria-hidden /> : null}
                </div>
                {isFoldable ? (
                  <button
                    type="button"
                    className={styles.foldToggle}
                    aria-expanded={expanded}
                    onClick={() => setExpanded((prev) => !prev)}
                  >
                    <span>{expanded ? t('showLess') : t('showMore')}</span>
                    <ChevronDownIcon
                      size={13}
                      strokeWidth={2}
                      className={clsx(styles.foldChevron, expanded && styles.foldChevronOpen)}
                      aria-hidden
                    />
                  </button>
                ) : null}
              </div>
              <svg
                className={styles.bubbleTail}
                width="14"
                height="20"
                viewBox="0 0 14 20"
                fill="none"
                aria-hidden
              >
                <path
                  d="M0 0 H6 C6 11 8.5 16.5 14 19 C9.5 19.8 4.2 18.8 0 16 Z"
                  fill="currentColor"
                />
              </svg>
            </div>
            </>
          ) : null}
          <div className={styles.bottom}>
            <div className={clsx(styles.actions, isLast && styles.alwaysShow)}>
              {message.content ? <CopyButton text={message.content} /> : null}
              <IconButton
                icon={<MaterialEditIcon />}
                tooltip={t('editMessage')}
                tooltipPlacement="bottom"
                disabled={busy}
                onClick={() => {
                  setDraft(message.content)
                  setEditing(true)
                }}
              />
            </div>
            <BranchSwitcher versions={versions} disabled={busy} onSelect={onSelectVersion} />
          </div>
        </>
      )}
    </div>
  )
})
