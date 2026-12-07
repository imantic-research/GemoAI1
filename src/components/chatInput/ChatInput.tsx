import clsx from 'clsx'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
// v1.58.0：输入行的喇叭开关已迁居 Settings → General（SoundRow）——
// Composer 右侧只留 语音输入 + 发送/停止（用户命令 «غير مكانها لي general»）。
import { ArrowUpIcon, PlusIcon, X } from 'lucide-react'
import {
  IconStopFill16,
} from '../base/icons.js'
import { useSettings } from '../../services/settings.js'
import { useIsMobile } from '../../app/viewport.js'
import { sendMessage, stopReply, useChatStore } from '../../services/chat/store/index.js'
// v1.22.0 Queued Sends：排队态订阅 + 取消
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
// v1.45.0 Text Chips：mention / url / email 一套分词 —— 镜像层零位移着色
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
// v1.57.0：命令面板（Ctrl/⌘+K）贴齐发送框 —— 挂载时登记真实 Composer 元素
import { registerComposer } from './composerAnchor.js'
// v1.48.0：Tool approvals 迁居发送框内 —— + 旁的模式彩色盾形图标（原下方整行已拆）
// v1.48.0：录音界面重设计（ChatGPT/Grok 同感）—— 录音/转写态接管输入区
import { ensureApiKey } from '../settings/settingsDialogState.js'
// v1.40.0 Auth Gate：Gemo Cloud 默认通道以 Firebase token 鉴权 —— 发送 / 语音转写
// 等即时消耗通道的动作必须已登录（未登录 → 打开登录窗并返回 false）。
// v1.57.3：闸门收窄为「仅 Gemo Cloud 通道需要登录」（cloudChannelActive）——
// BYOK 服务商自带 Key，登出即可用；旧的无条件闸门让自定义通道的未登录
// 用户按发送只会被打开登录窗（发送按钮看似失灵）。
import { ensureSignedIn } from '../../services/auth/store.js'
import { cloudChannelActive } from '../../services/providers/store.js'
// v1.42.0（用户命令）：发送框内的 ModelSelector 已拆除 —— 会话头部右上角的
// ModelSelectorTop 是唯一的模型选择器（Welcome 新对话页右上角也挂同一枚）。
// components/settings/ModelSelector.tsx 保留在代码库中备用，仅不再挂载。
// v1.22.3：模式选择器已迁居侧栏顶部（mبدل الوضع المحذوف في v1.53.0，ChatGPT 同款）——
// 用户命令「زيله من صندوق ارسال غير مكانه」：发送框不再承载模式入口。
import { DragMask, useFileDrop } from './DragMask.js'
import { showToast } from '../base/toastState.js'
import { ACCEPT, MAX_ZIP_SIZE_MB, useUploads } from '../../services/attachments.js'
import { THREE_D_TEMPLATES } from '../../services/chat/threeD.js'
import { isZipName, probeZipSignature } from '../../services/agent/workspaceImport.js'
import { DraftAttachments } from './DraftAttachments.js'
import { useVoiceInput } from './useVoiceInput.js'
// v1.22.3：模式提示音随模式入口一起迁往侧栏（mبدل الوضع المحذوف في v1.53.0）
import { VoiceButton } from './VoiceButton.js'
import { Spectrum } from './Spectrum.js'
// v1.48.0：Tool approvals（发送框内彩色盾形图标）+ 录音接管层（ChatGPT/Grok 同感）
import { ApprovalSelector } from './ApprovalSelector.js'
import { VoiceRecorder } from './VoiceRecorder.js'
import { useTranslate } from '../../i18n/index.js'
import styles from './ChatInput.module.css'

/** 输入框：自适应高度的文本框 + @ 工具面板（Cloud Blur Reveal）+ 文件 + 深度思考开关 + 语音输入 + 发送 / 停止。
 *  v9.6.4：Composer 内不再有实时状态条（头像 / 专家名 / Ready / Completed）——
 *  执行状态由消息流内的 Agent 时间线如实呈现，输入区保持纯净。 */
export const ChatInput = memo(function ChatInput({ sessionId }: { sessionId: string | null }) {
  // 切换目标时释放录音、转写和 DOM 状态；文字与附件由草稿服务保留。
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
  // v1.0.2：按钮状态的真实源是会话记录（agent = session.mode）——
  // 旧实现只读内存草稿，刷新页面后「会话明明锁着 agent 按钮却熄灭」错位。新对话（null）
  // 没有会话记录，读草稿；首条消息发送时移植到新会话。
  // 会话摘要列表常驻内存（含 mode），读取它可避免详情缓存异步加载期的按钮闪灭。
  // v1.22.2：模式选择器沿用同一真实源 —— Work = agent 引擎（同管线，展示名换了）。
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
  // v1.22.2：引擎由模式选择器决定（Chat / Work —— Work = 原 Agent 引擎，同名换装）；
  // 手动能力 = @ 工具面板四件套（Image / GIF / Deep Research / Plugins）。
  // Browser / Agent 属于引擎内部能力，不进面板 —— 由 Work 模式按需自动调用。
  // 插件开关控制语音输入等功能
  useIntegrations((state) => state.plugins)
  const voiceEnabled = isPluginEnabled('plugin-voice-input')
  const fileInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const togglesRef = useRef<HTMLDivElement>(null)
  // v1.22.1：+ 按钮的 Tools Popover（Cloud Blur Reveal）—— 退场 170ms 播完再卸载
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
  // ---- @ 指令（v9.2 Inline Mentions）----
  const mirrorRef = useRef<HTMLDivElement>(null)
  const caretMarkerRef = useRef<HTMLSpanElement>(null)
  const composerRef = useRef<HTMLDivElement>(null)
  // v1.57.0：命令面板锚点登记（Ctrl/⌘+K 贴齐发送框；卸载注销，无 Composer 界面回退居中）
  useEffect(() => {
    registerComposer(composerRef.current)
    return () => registerComposer(null)
  }, [])
  const [caret, setCaret] = useState(0)
  const [palettePos, setPalettePos] = useState<{ bottom: number; left: number; width?: number } | null>(
    null
  )
  // v1.41.0：pluginOpen / PluginToolsPopover 已随 Apps & Plugins 系统移除
  // IME 组合期（中文等）：textarea 恢复实色并隐藏着色层，避免同位置双重绘制
  const [composing, setComposing] = useState(false)
  // v9.6.4 修复：Esc / 点击外部关闭改用 state —— ref 变更不触发重渲染，
  // 旧实现按 Esc 后面板悬而不落（同一查询不再弹；查询变了自动恢复）
  const [mentionDismissed, setMentionDismissed] = useState<string | null>(null)
  const mentionState = readMentionState(text, caret)
  const mentionTools = useMemo(
    () => (mentionState ? filterTools(mentionState.query) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mentionState?.query, mentionState?.start, text]
  )
  // 用户按 Esc 关闭后，同一查询不再弹；查询变了（继续输入）自动恢复
  const paletteVisible =
    mentionState !== null &&
    mentionTools.length > 0 &&
    mentionDismissed !== `${mentionState.start}:${mentionState.query}` &&
    !importingHistory
  const [mentionIndex, setMentionIndex] = useMentionIndex(mentionTools.length)

  // v9.6.4 退场动画：关闭时面板保持挂载 170ms 播完云雾反向再卸载；
  // 期间沿用最后一次的位置与工具列表（选中工具会立即改写文本，不能跟着变空）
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

  // 面板定位：光标标记点（镜像层内零宽 span）→ 视口坐标。
  // v9.6.4：面板紧贴输入框上缘（gap 仅 6px，同圆角语言），
  // 左侧对齐光标（面板宽 320px，不越视口）—— 视觉上是输入框的延伸，不是孤立浮层。
  useLayoutEffect(() => {
    const marker = caretMarkerRef.current
    const mirror = mirrorRef.current
    if (!paletteVisible || !marker || !mirror) {
      setPalettePos(null)
      return
    }
    // v1.55.0（用户规格 «صندوق نفس مقاس صندوق ارسال» · إصلاح فتح @ بدقة）：
    // 面板 = 输入框本体的延伸：同宽、同左缘、紧贴其上缘 8px。旧实现用固定的
    // 320px 宽度 + `Math.max(..., 260)` 的底距下限 —— 输入框靠近视口底部时面板
    // 被强行推到 260px 之外（悬空/压住正文），窄屏上又溢出右缘。现在全部以
    // composerRef 的真实盒子为准，并被夹在视口内。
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
    // v1.14.0（用户命令根治：发 ZIP 智能体必须在自己的环境里打开它）：
    // ZIP 是一等附件 —— 一包一张卡，不再在输入框里拆成扁平文件卡（旧实现
    // split('/').pop() 丢光目录结构、50 张卡上限、真实项目必失败）。
    // 发送时整包解进会话工作区（保留目录树），agent 工具直接按真实路径读取。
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
      // 超限的 ZIP：addAll 的整批校验已经拒绝并说明了原因 —— 探测/排队 toast 不能再唱反调
      if (zip.size > MAX_ZIP_SIZE_MB * 1024 * 1024) {
        continue
      }
      // 附件探测：PK 签名缺失 = 损坏 / 加密 —— 现在就如实说，不等发送时才失败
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

  // 欢迎页导入后会话 ID 不变，不能依赖卸载取消语音；订阅开始事件也覆盖快速完成的导入。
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

  // 移动端录音时用频谱替代输入框内容
  const recording = voice.status === 'recording'
  // v1.48.0：录音 / 转写态 —— VoiceRecorder 接管输入区（ChatGPT/Grok 同款）
  const voiceActive = voice.status !== 'idle'

  // v1.48.0：录音开始时收起 + 弹层 —— 录音层接管后它们不应悬空
  useEffect(() => {
    if (voiceActive) {
      setPlusOpen(false)
    }
  }, [voiceActive])

  // v9.3 动态高度状态：聚焦即完整、失焦即紧凑（streaming 收缩在 className 里处理）
  const [composerFocused, setComposerFocused] = useState(false)

  // v1.22.0 Queued Sends：流式运行中不再禁用发送 —— Enter / 发送键把消息排队
  // （回合并入自动发出，竞品共识行为）。旧实现按钮禁用 + Enter 静默无效，
  // 用户以为已发出实际什么都没发生。
  const canSend = !importingHistory && voice.status === 'idle' && draftReady
  const queuedThisSession = useQueuedSends((state) => (sessionId !== null && Object.hasOwn(state.items, sessionId)) || false)

  const send = () => {
    // v1.40.0 Auth Gate（「消息发不出去」根因修复）：Gemo Cloud 的 apiKey 就是
    // Firebase ID token —— 未登录时恒为空，请求注定失败且界面毫无反馈。
    // 未登录 → 打开登录窗 + 明确报错，绝不静默吞掉；输入 / 草稿 / 附件不受影响。
    // v1.57.3：仅 Gemo Cloud 通道需要登录（BYOK 通道登出即可用）。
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
    // 文本与上传完成态由提交动作读取最新快照，不使用上一次渲染的草稿。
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

  // v1.45.0 Text Chips：镜像层分段渲染 —— mention / url / email 各自品牌色；
  // 零内边距（.linkToken 无 padding）→ 与 textarea 原生文字逐字符对齐，光标不漂移。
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
          // 移动端不自动聚焦，避免一打开就弹出键盘
          autoFocus={!isMobile}
          disabled={importingHistory}
          value={text}
          onChange={(event) => {
            setText(event.target.value)
            setCaret(event.target.selectionStart)
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onMouseDown={(event) => {
            // 首次点击时手动聚焦，避免 Safari 把整个页面滚到输入框位置。
            if (isMobile && event.button === 0 && document.activeElement !== event.currentTarget) {
              event.preventDefault()
              event.currentTarget.focus({ preventScroll: true })
            }
          }}
          onScroll={(event) => {
            // 镜像层（着色层）与 textarea 同步滚动
            if (mirrorRef.current) {
              mirrorRef.current.scrollTop = event.currentTarget.scrollTop
            }
          }}
          onKeyDown={(event) => {
            // @ 工具面板导航（v9.6.4）：↑↓ 换行 · Enter/Tab 选中 · Esc 关闭 —— 抢在发送之前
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
            // IME 可靠性（v1.40.0）：isComposing 之外再加 keyCode 229（Process）兜底 ——
            // 个别引擎在合成期上报的 keydown 可能带 isComposing=false；真实回车恒为 13，
            // 不会误伤。合成中的回车绝不发送。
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
                // 录音 / 转写中的点击 = 取消 —— 不受闸门限制（必须永远能停下来）
                if (voice.status !== 'idle') {
                  void voice.toggle()
                  return
                }
                // v1.40.0 Auth Gate：转写请求与发送共用同一通道（Gemo Cloud 需要
                // Firebase token）—— 未登录不开录音：打开登录窗 + 明确提示。
                // v1.57.3：仅 Gemo Cloud 通道需要登录（BYOK 通道登出即可用）。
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
