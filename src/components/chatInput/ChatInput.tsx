import clsx from 'clsx'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpIcon, PlusIcon, X } from 'lucide-react'
import {
  IconStopFill16,
} from '../base/icons.js'
import { useSettings } from '../../services/settings.js'
import { useIsMobile } from '../../app/viewport.js'
import { sendMessage, stopReply, useChatStore } from '../../services/chat/store/index.js'
import { discardQueuedSend, useQueuedSends } from '../../services/chat/store/sendQueue.js'
import { isPluginEnabled, useIntegrations } from '../../services/integrations/store.js'
import {
  ToolsPalette,
  PlusToolsPopover,
  ToolGlyph,
  filterTools,
  readMentionState,
  useMentionIndex,
  COMPOSER_TOOLS,
  type ComposerTool,
  type ComposerToolId,
} from './Mentions.js'
import { chipColorOf, parseTextChips, type TextChipSegment } from '../../utils/textChips.js'
import {
  addDraftFiles,
  EMPTY_DRAFT,
  getDraft,
  prepareDraftMessage,
  removeDraftAttachment,
  retryDraftAttachment,
  setDraftText,
  setDraftTool,
  setDraftSkill,
  useDrafts,
} from '../../services/chat/drafts.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import { Tooltip } from '../base/Tooltip.js'
import { FlaskConicalIcon } from '../base/icons.js'
import { registerComposer } from './composerAnchor.js'
import { ensureApiKey } from '../settings/settingsDialogState.js'
import { ensureSignedIn } from '../../services/auth/store.js'
import { cloudChannelActive } from '../../services/providers/store.js'
import { DragMask, useFileDrop } from './DragMask.js'
import { showToast } from '../base/toastState.js'
import { ACCEPT, MAX_ZIP_SIZE_MB, useUploads } from '../../services/attachments.js'
import { THREE_D_TEMPLATES } from '../../services/chat/threeD.js'
import { isZipName, probeZipSignature } from '../../services/agent/workspaceImport.js'
import { DraftAttachments } from './DraftAttachments.js'
import { useVoiceInput } from './useVoiceInput.js'
import { VoiceButton } from './VoiceButton.js'
import { Spectrum } from './Spectrum.js'
import { ApprovalSelector } from './ApprovalSelector.js'
import { VoiceRecorder } from './VoiceRecorder.js'
import { useTranslate } from '../../i18n/index.js'
import styles from './ChatInput.module.css'

export const ChatInput = memo(function ChatInput({ sessionId }: { sessionId: string | null }) {
  return <Input key={sessionId === null ? 'new' : `session:${sessionId}`} sessionId={sessionId} />
})

const Input = ({ sessionId }: { sessionId: string | null }) => {
  const t = useTranslate()
  const draft = useDrafts((state) => state.drafts.get(sessionId) ?? EMPTY_DRAFT)
  const { text, attachments } = draft
  const setText = (value: string) => setDraftText(sessionId, value)
  const draftReady = useUploads((state) => prepareDraftMessage(draft, state.tasks) !== null)
  const streaming = useChatStore(
    (state) => sessionId !== null && Object.hasOwn(state.streaming, sessionId)
  )
  const sessionMode = useChatStore((state) => {
    if (sessionId === null) {
      return null
    }
    const summary = state.sessions.find((item) => item.id === sessionId)
    return summary?.mode ?? state.sessionCache[sessionId]?.mode ?? null
  })
  const agentPressed = sessionId === null ? draft.agent : sessionMode === 'agent'
  const importingHistory = useChatStore((state) => state.importingHistory)
  const isMobile = useIsMobile()
  useIntegrations((state) => state.plugins)
  const voiceEnabled = isPluginEnabled('plugin-voice-input')
  const fileInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const togglesRef = useRef<HTMLDivElement>(null)
  const plusButtonRef = useRef<HTMLButtonElement>(null)
  const [plusOpen, setPlusOpen] = useState(false)
  const [plusPhase, setPlusPhase] = useState<'closed' | 'open' | 'closing'>('closed')
  useEffect(() => {
    if (plusOpen) {
      setPlusPhase('open')
      return
    }
    setPlusPhase((phase) => (phase === 'open' ? 'closing' : phase))
    const timer = setTimeout(() => setPlusPhase('closed'), 180)
    return () => clearTimeout(timer)
  }, [plusOpen])
  const mirrorRef = useRef<HTMLDivElement>(null)
  const caretMarkerRef = useRef<HTMLSpanElement>(null)
  const composerRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    registerComposer(composerRef.current)
    return () => registerComposer(null)
  }, [])
  const [caret, setCaret] = useState(0)
  const [palettePos, setPalettePos] = useState<{ bottom: number; left: number; width?: number } | null>(
    null
  )
  const [composing, setComposing] = useState(false)
  const [mentionDismissed, setMentionDismissed] = useState<string | null>(null)
  const mentionState = readMentionState(text, caret)
  const mentionTools = useMemo(
    () => (mentionState ? filterTools(mentionState.query) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mentionState?.query, mentionState?.start, text]
  )
  const paletteVisible =
    mentionState !== null &&
    mentionTools.length > 0 &&
    mentionDismissed !== `${mentionState.start}:${mentionState.query}` &&
    !importingHistory
  const [mentionIndex, setMentionIndex] = useMentionIndex(mentionTools.length)

  const [palettePhase, setPalettePhase] = useState<'closed' | 'open' | 'closing'>('closed')
  const lastPalettePos = useRef<{ bottom: number; left: number; width?: number } | null>(null)
  const lastPaletteTools = useRef<ComposerTool[]>([])
  if (paletteVisible) {
    lastPaletteTools.current = mentionTools
    if (palettePos) {
      lastPalettePos.current = palettePos
    }
  }
  useEffect(() => {
    if (paletteVisible) {
      setPalettePhase('open')
      return
    }
    setPalettePhase((phase) => (phase === 'open' ? 'closing' : phase))
    const timer = setTimeout(() => setPalettePhase('closed'), 180)
    return () => clearTimeout(timer)
  }, [paletteVisible])

  useLayoutEffect(() => {
    const marker = caretMarkerRef.current
    const mirror = mirrorRef.current
    if (!paletteVisible || !marker || !mirror) {
      setPalettePos(null)
      return
    }
    const box = composerRef.current?.getBoundingClientRect()
    const width = Math.round(box?.width ?? 320)
    const left = Math.max(
      8,
      Math.min(box ? box.left : marker.getBoundingClientRect().left, window.innerWidth - width - 8)
    )
    const bottom = Math.max(8, window.innerHeight - (box ? box.top : marker.getBoundingClientRect().top) + 8)
    setPalettePos({ bottom, left, width })
  }, [paletteVisible, text, caret])

  const selectTool = (tool: ComposerTool) => {
    const fragment = mentionState
    if (fragment) {
      const next = text.slice(0, fragment.start) + text.slice(fragment.end)
      setMentionDismissed(null)
      setText(next)
      const caretNext = fragment.start
      requestAnimationFrame(() => {
        const textarea = textareaRef.current
        if (textarea) {
          textarea.focus({ preventScroll: true })
          textarea.setSelectionRange(caretNext, caretNext)
          setCaret(caretNext)
        }
      })
    }
    setDraftTool(sessionId, tool.id)
  }

  useLayoutEffect(() => {
    const toggles = togglesRef.current
    if (!toggles) {
      return
    }

    const updateLabels = () => {
      toggles.classList.remove(styles.collapsedToggles)
      toggles.classList.toggle(styles.collapsedToggles, toggles.scrollWidth > toggles.clientWidth)
    }

    updateLabels()
    const observer = new ResizeObserver(updateLabels)
    observer.observe(toggles)
    return () => observer.disconnect()
  }, [t])

  const acceptFiles = (files: File[]) => {
    if (files.length === 0 || useChatStore.getState().importingHistory || !ensureApiKey()) {
      return
    }
    const addAll = (list: File[]) => {
      if (list.length === 0) {
        return
      }
      const error = addDraftFiles(sessionId, list, useSettings.getState().apiKey ?? '')
      if (error) {
        showToast(error)
      }
    }
    const zips = files.filter((file) => isZipName(file.name))
    addAll(files)
    for (const zip of zips) {
      if (zip.size > MAX_ZIP_SIZE_MB * 1024 * 1024) {
        continue
      }
      void probeZipSignature(zip).then((looksFine) => {
        if (!looksFine) {
          showToast({ key: 'zipCorrupt', params: { name: zip.name } })
          return
        }
        showToast({ key: 'zipQueued', params: { name: zip.name } })
      })
    }
  }
  const retryFile = useCallback(
    (id: string) => {
      if (!useChatStore.getState().importingHistory && ensureApiKey()) {
        retryDraftAttachment(sessionId, id, useSettings.getState().apiKey ?? '')
      }
    },
    [sessionId]
  )
  const removeFile = useCallback(
    (id: string) => {
      if (!useChatStore.getState().importingHistory) {
        removeDraftAttachment(sessionId, id)
      }
    },
    [sessionId]
  )
  const dragging = useFileDrop(acceptFiles)

  const voice = useVoiceInput((transcript) => {
    const textarea = textareaRef.current
    const current = getDraft(sessionId).text
    const start = textarea?.selectionStart ?? current.length
    const end = textarea?.selectionEnd ?? current.length
    setText(current.slice(0, start) + transcript + current.slice(end))
    requestAnimationFrame(() => {
      textarea?.focus({ preventScroll: true })
      textarea?.setSelectionRange(start + transcript.length, start + transcript.length)
    })
  })

  const cancelVoice = voice.cancel
  useEffect(
    () =>
      useChatStore.subscribe((state, previous) => {
        if (state.importingHistory && !previous.importingHistory) {
          cancelVoice()
        }
      }),
    [cancelVoice]
  )

  const recording = voice.status === 'recording'
  const voiceActive = voice.status !== 'idle'

  useEffect(() => {
    if (voiceActive) {
      setPlusOpen(false)
    }
  }, [voiceActive])

  const [composerFocused, setComposerFocused] = useState(false)

  const canSend = !importingHistory && voice.status === 'idle' && draftReady
  const queuedThisSession = useQueuedSends((state) => (sessionId !== null && Object.hasOwn(state.items, sessionId)) || false)

  const send = () => {
    if (cloudChannelActive() && !ensureSignedIn()) {
      showToast({ key: 'authNeedToSignIn', type: 'error' })
      return
    }
    if (
      useChatStore.getState().importingHistory ||
      voice.status !== 'idle' ||
      !prepareDraftMessage(getDraft(sessionId), useUploads.getState().tasks)
    ) {
      return
    }
    if (!ensureApiKey() || !sendMessage(sessionId)) {
      return
    }
    stopReadAloud()
    if (isMobile) {
      textareaRef.current?.blur()
    } else {
      textareaRef.current?.focus()
    }
  }

  const renderChipSegments = (source: string, prefix: string) =>
    parseTextChips(source).map((segment: TextChipSegment, index: number) =>
      segment.kind === 'text' ? (
        <span key={`${prefix}${index}`}>{segment.text}</span>
      ) : (
        <span
          key={`${prefix}${index}`}
          className={segment.kind === 'mention' ? styles.mentionToken : styles.linkToken}
          style={{ color: chipColorOf(segment) }}
        >
          {segment.text}
        </span>
      )
    )

  return (
    <>
    <div
      ref={composerRef}
      className={clsx(
        styles.wrapper,
        sessionId === null ? styles.home : styles.session,
        agentPressed && styles.agentMode,
        (streaming || (!composerFocused && text.length === 0)) && styles.compact
      )}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          textareaRef.current?.focus({ preventScroll: true })
        }
      }}
    >
      {}
      {}
      {}
      {draft.tool === '3d' ? (
        <div className={styles.threeDTemplates} role="toolbar" aria-label={t('toolName3D')}>
          {THREE_D_TEMPLATES.map((template) => (
            <button
              key={template.id}
              type="button"
              className={styles.threeDTemplate}
              onClick={() => setText(template.prompt)}
            >
              {template.title}
            </button>
          ))}
        </div>
      ) : null}
      <DraftAttachments items={attachments} onRetry={retryFile} onRemove={removeFile} />
      {}
      {queuedThisSession && sessionId ? (
        <div className={styles.queuedRow} role="status">
          <span className={styles.queuedDot} aria-hidden />
          <span className={styles.queuedText}>{t('queuedSendChip')}</span>
          <button
            type="button"
            className={styles.queuedCancel}
            onClick={() => discardQueuedSend(sessionId)}
          >
            {t('queuedSendCancel')}
          </button>
        </div>
      ) : null}
      {}
      {voiceActive ? (
        <VoiceRecorder
          status={voice.status}
          seconds={voice.seconds}
          interim={voice.interim}
          getAnalyser={voice.getAnalyser}
          onCancel={voice.cancel}
          onConfirm={() => void voice.toggle()}
        />
      ) : null}
      {!voiceActive ? (
      <div className={styles.textareaWrapper}>
        <textarea
          ref={textareaRef}
          data-chat-input
          className={clsx(
            styles.textarea,
            composing && styles.textareaComposing,
            recording && isMobile && styles.textareaHidden
          )}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={(event) => {
            setComposing(false)
            setCaret(event.currentTarget.selectionStart)
          }}
          onFocus={() => setComposerFocused(true)}
          onBlur={() => setComposerFocused(false)}
          placeholder={t('chatInputPlaceholderUnified')}
          rows={2}
          autoFocus={!isMobile}
          disabled={importingHistory}
          value={text}
          onChange={(event) => {
            setText(event.target.value)
            setCaret(event.target.selectionStart)
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onMouseDown={(event) => {
            if (isMobile && event.button === 0 && document.activeElement !== event.currentTarget) {
              event.preventDefault()
              event.currentTarget.focus({ preventScroll: true })
            }
          }}
          onScroll={(event) => {
            if (mirrorRef.current) {
              mirrorRef.current.scrollTop = event.currentTarget.scrollTop
            }
          }}
          onKeyDown={(event) => {
            if (paletteVisible) {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setMentionIndex(mentionIndex + 1)
                return
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault()
                setMentionIndex(mentionIndex - 1)
                return
              }
              if (
                (event.key === 'Enter' || event.key === 'Tab') &&
                !event.nativeEvent.isComposing &&
                event.keyCode !== 229
              ) {
                event.preventDefault()
                selectTool(mentionTools[Math.min(mentionIndex, mentionTools.length - 1)])
                return
              }
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                if (mentionState) {
                  setMentionDismissed(`${mentionState.start}:${mentionState.query}`)
                }
                return
              }
            }
            if (
              event.key === 'Enter' &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing &&
              event.keyCode !== 229
            ) {
              event.preventDefault()
              send()
            }
          }}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData.files)
            if (files.length > 0) {
              event.preventDefault()
              acceptFiles(files)
            }
          }}
        />
        {recording && isMobile ? <Spectrum getAnalyser={voice.getAnalyser} /> : null}
        {}
        <div
          ref={mirrorRef}
          className={clsx(styles.mirror, styles.mirrorHighlight, composing && styles.mirrorHidden)}
          aria-hidden
        >
          {paletteVisible && mentionState
            ? [
                ...renderChipSegments(text.slice(0, caret), 'a'),
                <span key="marker" ref={caretMarkerRef} className={styles.caretMarker}>
                  {'\u200b'}
                </span>,
                ...renderChipSegments(text.slice(caret), 'b'),
                '\n',
              ]
            : [...renderChipSegments(text, 'm'), '\n']}
        </div>
      </div>
      ) : null}
      {}
      {palettePhase !== 'closed' && lastPalettePos.current ? (
        <ToolsPalette
          tools={mentionTools.length > 0 ? mentionTools : lastPaletteTools.current}
          activeIndex={Math.min(mentionIndex, Math.max(mentionTools.length - 1, 0))}
          position={palettePos ?? lastPalettePos.current}
          closing={palettePhase === 'closing'}
          onHover={setMentionIndex}
          onSelect={selectTool}
          onClose={() => {
            if (mentionState) {
              setMentionDismissed(`${mentionState.start}:${mentionState.query}`)
            }
          }}
        />
      ) : null}
      {}
      {}
      {plusPhase !== 'closed' ? (
        <PlusToolsPopover
          anchor={plusButtonRef}
          box={composerRef}
          closing={plusPhase === 'closing'}
          onUpload={() => {
            if (!useChatStore.getState().importingHistory && ensureApiKey()) {
              fileInputRef.current?.click()
            }
          }}
          onSelectTool={(tool) => {
            setDraftTool(sessionId, tool.id)
            requestAnimationFrame(() => {
              textareaRef.current?.focus({ preventScroll: true })
            })
          }}
          onClose={() => setPlusOpen(false)}
        />
      ) : null}
      {}
      {!voiceActive ? (
      <div className={styles.functionRow}>
        {}
        <div ref={togglesRef} className={styles.toggles}>
          {}
          <Tooltip content={t('plusToolsLabel')}>
            <button
              ref={plusButtonRef}
              type="button"
              className={clsx(styles.plusButton, plusOpen && styles.plusButtonOpen)}
              aria-label={t('plusToolsLabel')}
              aria-haspopup="listbox"
              aria-expanded={plusOpen}
              disabled={importingHistory}
              onClick={() => setPlusOpen((value) => !value)}
            >
              <PlusIcon className={styles.plusIcon} aria-hidden />
            </button>
          </Tooltip>
          {}
          <ApprovalSelector />
          {}
          {}
          {draft.tool ? (
            <ActiveToolChip tool={draft.tool} onRemove={() => setDraftTool(sessionId, null)} />
          ) : null}
          {}
          {draft.skill ? (
            <ActiveSkillChip name={draft.skill.name} onRemove={() => setDraftSkill(sessionId, null)} />
          ) : null}
        </div>
        <div className={styles.right}>
          {}
          {}
          {voiceEnabled ? (
            <VoiceButton
              status={voice.status}
              disabled={!voice.available}
              seconds={voice.seconds}
              onClick={() => {
                if (voice.status !== 'idle') {
                  void voice.toggle()
                  return
                }
                if (cloudChannelActive() && !ensureSignedIn()) {
                  showToast({ key: 'authNeedToSignIn', type: 'error' })
                  return
                }
                if (!useChatStore.getState().importingHistory && ensureApiKey()) {
                  void voice.toggle()
                }
              }}
            />
          ) : null}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            hidden
            accept={`${ACCEPT},.zip`}
            onChange={(event) => {
              acceptFiles(Array.from(event.target.files ?? []))
              event.target.value = ''
            }}
          />
          {streaming && sessionId && !draftReady ? (
            <button
              type="button"
              className={clsx(styles.sendButton, styles.stopButton)}
              aria-label={t('chatInputStopButtonTooltip')}
              onClick={() => {
                stopReadAloud()
                stopReply(sessionId)
              }}
            >
              <IconStopFill16 />
            </button>
          ) : (
            <button
              type="button"
              className={clsx(styles.sendButton, !canSend && styles.disabled)}
              aria-label={t('send')}
              aria-disabled={!canSend}
              onClick={send}
            >
              <ArrowUpIcon className={styles.sendIcon} aria-hidden />
            </button>
          )}
        </div>
      </div>
      ) : null}
      {dragging ? <DragMask /> : null}
    </div>
    {}
    </>
  )
}

const ActiveToolChip = ({
  tool,
  onRemove,
}: {
  tool: ComposerToolId
  onRemove: () => void
}) => {
  const t = useTranslate()
  const def = COMPOSER_TOOLS[tool]
  return (
    <span
      className={styles.toolChip}
      style={{
        color: def.color,
        background: `color-mix(in srgb, ${def.color} 9%, transparent)`,
        borderColor: `color-mix(in srgb, ${def.color} 24%, transparent)`,
      }}
    >
      <ToolGlyph id={tool} size={13} />
      <span className={styles.toolChipName}>{t(def.nameKey)}</span>
      <button
        type="button"
        className={styles.toolChipRemove}
        aria-label={`${t(def.nameKey)} — ${t('toolChipRemove')}`}
        title={t('toolChipRemove')}
        onClick={onRemove}
      >
        <X size={11} strokeWidth={2} aria-hidden />
      </button>
    </span>
  )
}

/**
 * ActiveSkillChip — v0.6.1 design pass（用户命令逐条）：
 * «لما اضغط علي كلمه try skill … لازم تضهر اسم سكيلز في صندوق ارسال محاط بي
 * صندوق رمادي خفيف» → 浅灰描边 chip（flask 图标 + 技能名 + ×）。
 * «اعمل انميشين يتعدي علي نص كا برقه … يتتعدي علي اسم سكيلز» → 电光扫过动画：
   一道亮光沿文字反复掠过（background-clip:text 光带 + 循环 sweep）。
 */
const ActiveSkillChip = ({ name, onRemove }: { name: string; onRemove: () => void }) => {
  const t = useTranslate()
  return (
    <span className={styles.skillChip}>
      <FlaskConicalIcon className={styles.skillChipIcon} width={13} height={13} aria-hidden />
      <span className={styles.skillChipName}>{name}</span>
      <button
        type="button"
        className={styles.toolChipRemove}
        aria-label={`${name} — ${t('toolChipRemove')}`}
        title={t('toolChipRemove')}
        onClick={onRemove}
      >
        <X size={11} strokeWidth={2} aria-hidden />
      </button>
    </span>
  )
}
