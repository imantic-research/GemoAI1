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
  useDrafts,
} from '../../services/chat/drafts.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import { Tooltip } from '../base/Tooltip.js'
import { ModeSelector } from './ModeSelector.js'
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

/** 输入框：自适应高度的文本框 + @ 工具面板（Cloud Blur Reveal）+ 文件 + 深度思考开关 + 语音输入 + 发送 / 停止。
 *  v9.6.4：Composer 内不再有实时状态条（头像 / 专家名 / Ready / Completed）——
 *  执行状态由消息流内的 Agent 时间线如实呈现，输入区保持纯净。 */
export const ChatInput = memo(function ChatInput({ sessionId }: { sessionId: string | null }) {
  return <Input key={sessionId === null ? 'new' : `session:${sessionId}`} sessionId={sessionId} />
})

/** 质量档 / 力度：2026 规范 —— 输入框保持干净，只留模型名（力度在模型菜单里选）。 */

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

  /** v9.6.4 选中工具：@ 片段（含筛选文字）从正文删除，不把工具名写进文本 ——
   *  工具状态进草稿，彩色 Chip 出现在模型名旁；Plugins 就地打开插件选择浮层。
   *  正文其余内容原样保留，光标回到 @ 原位置。 */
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

  /** 转写结果插入到光标处，并把光标移到插入内容之后 */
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
        /* v1.0.6 模式指示（用户拍板）：Agent 会话 = 输入框整体换或色边框（浅深主题各自调色），
           不再只靠按钮点亮 —— 一眼看出当前会话锁在哪个引擎上 */
        agentPressed && styles.agentMode,
        /* v9.3 动态高度：模型正在回复（或本会话从未聚焦且无草稿）时输入框收缩为紧凑态；
           聚焦 / 有草稿即恢复完整高度 —— Composer Expand 180–260ms */
        (streaming || (!composerFocused && text.length === 0)) && styles.compact
      )}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          textareaRef.current?.focus({ preventScroll: true })
        }
      }}
    >
      {/* v9.6.4：Composer 内不再有实时状态条 —— 头像 / 专家名 / Ready / Completed
          等执行状态由消息流内的 Agent 时间线呈现，输入区保持纯净（用户拍板）。 */}
      {/* v9.2：@ 指令以 Inline 彩色标记留在正文原位（不再有独立徽章 / 标签盒） */}
      {/* v1.6.0：@3d 模板 chips —— 即点即填（旧 3D Work 页模板移植到 Composer） */}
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
      {/* v1.22.0 Queued Sends：排队徽标 —— 消息将在当前回合并入后自动发出。
          可取消（取消后文本留在输入框，不发不丢）。 */}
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
      {/* v1.49.0（用户命令 «زيله تبع أختار لغه — Auto من نضام يتعرف»）：录音 /
          转写态接管输入区 —— 波形 + 实时中间文本（系统自动语言检测）+ 取消 × /
          确认发送双圆钮；语言徽章行已从根部移除。 */}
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
        {/* 着色镜像层（Inline Mentions + Text Chips）：与 textarea 完全同版式，
            @指令 / 链接 / 邮箱按自身配色留在原位（零位移 —— 无内边距）；
            textarea 文字透明 + 光标不透明 —— 原生光标 / 选区 / 撤销 / 粘贴全部保真 */}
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
      {/* @ 工具面板（Cloud Blur Reveal，贴输入框上方）+ @plugin 浮层（本会话插件开关） */}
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
      {/* v1.41.0：PluginToolsPopover 已移除（Apps & Plugins 系统退役） */}
      {/* v1.22.1：+ 的 Tools Popover（closing 期间保持挂载播完退场动画） */}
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
      {/* v1.48.0：录音态整行功能行（+ / approvals / 语音 / 发送）一并让位 ——
          ChatGPT/Grok 同款：录音层是唯一控制面（× 取消 + 波形 + 确认发送）。 */}
      {!voiceActive ? (
      <div className={styles.functionRow}>
        {/* v1.22.3 Composer：左侧 = + 附件 · Tool approvals（v1.48.0 迁入，彩色盾形）
            · 激活工具 Chip。右侧 = 语音 · 圆形上箭头发送 / 停止。
            v1.42.0（用户命令）：Composer 内的 ModelSelector 拆除 —— 全局只保留
            会话头部右上角的 ModelSelectorTop，不再有两枚选择器同屏。
            v1.15.0（用户命令）：ContextMeter 从输入框移除 —— 输入区只留发送要用的控件。 */}
        <div ref={togglesRef} className={styles.toggles}>
          {/* v1.56.0（مرجع الصورة 3）：Chat / Work 下拉 رجع — فاصل حقيقي بين
              محرك الشات ومحرك الوكيل، بنفس صندوق الإرسال وبجانب +. */}
          <ModeSelector sessionId={sessionId} />
          <span className={styles.toggleDivider} aria-hidden />
          {/* v1.22.3（用户规格 Part 1）：+ 圆形按钮 → Tools Popover ——
              Upload + 四件套；上传仍走真实文件选择器（拖拽 / 粘贴同一管线）。
              模式入口已迁居侧栏顶部（mبدل الوضع المحذوف في v1.53.0）—— 发送框只留发送要用的控件。 */}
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
          {/* v1.48.0（用户命令 «Tool approvals جيبها جنب + داخل صندوق الإرسال —
              أيقونة بلون … نافذة منبثقة محدثة»）：彩色盾形图标（readonly 琥珀 /
              standard 蓝 / full 绿）紧跟 +，点开同语言浮层选择模式 ——
              旧版下方整行已从根部拆除。 */}
          <ApprovalSelector />
          {/* v1.18.1（用户命令）：thinking 的重复按钮已从模式行删除 —— 唯一的思考
              开关在模型选择器菜单内（Thinking 项），一个模型一个开关，不再出现两个。 */}
          {/* 激活工具 Chip：跟在模式图标旁，彩色小药丸，× 可移除 */}
          {draft.tool ? (
            <ActiveToolChip tool={draft.tool} onRemove={() => setDraftTool(sessionId, null)} />
          ) : null}
        </div>
        <div className={styles.right}>
          {/* v1.58.0：喇叭开关已迁居 Settings → General（SoundRow）—— 右侧只留
              语音输入 + 发送 / 停止（用户命令 «غير مكانها لي general»） */}
          {/* v1.42.0（用户命令）：Composer 的 ModelSelector 已移除 —— 右侧只留
              语音输入按钮 + 发送 / 停止，发送键保持最右（margin-left:auto 由
              .right 整体承担，间距不变） */}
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
    {/* v1.48.0：Tool approvals 已迁入发送框（+ 旁的彩色盾形图标）—— 下方整行
        从根部拆除（v1.18.0 的临时落位不再存在，发送框下缘回归纯净）。 */}
    </>
  )
}

/** v1.22.2：PlanGlyph / Hammer 图标已随 Plan / Agent 无框按钮一并移除（用户命令）——
 *  v1.22.3：模式入口迁居侧栏顶部（mبدل الوضع المحذوف في v1.53.0）；Plan 引擎行为不变，仅无入口。 */

/** v1.45.0（用户规格 «تقدر تعمل مثل صوره هذه هيك تضهر بي لون و دقيق»）：
 *  激活工具 Chip 从「纯图标药丸」升级为图标 + 工具名（ChatGPT/工作流同款彩色
 *  徽章）：品牌色文字 + 9% 底 + 24% 描边，× 独立可点移除；出现 = Fade 200ms。
 *  发送后 UserMessage 气泡以半透明同款徽章复现 —— 用户一眼认出已发送。 */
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
