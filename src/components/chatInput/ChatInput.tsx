import clsx from 'clsx'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Clock } from 'lucide-react'
import { PlusIcon, X } from '../base/lucideMood.js'
import { useSettings } from '../../services/settings.js'
import { useIsMobile } from '../../app/viewport.js'
import { sendMessage, stopReply, useChatStore } from '../../services/chat/store/index.js'
import {
  dequeueQueuedSend,
  discardQueuedSend,
  editQueuedSend,
  useQueuedSends,
} from '../../services/chat/store/sendQueue.js'
import {
  createPastedTextFile,
  previewQueuedDraft,
  shouldConvertPasteToFile,
} from '../messages/messageEnhancements.js'
import { isPluginEnabled, useIntegrations } from '../../services/integrations/store.js'
import { PlusToolsPopover } from './Mentions.js'
import {
  readSlashState,
  filterSkills,
  useSlashIndex,
  SkillSlashPalette,
} from './SkillSlash.js'
import type { Skill } from '../../services/integrations/store.js'
import { chipColorOf, extractUrlsFromText, parseTextChips, SiteFavicon, type TextChipSegment } from '../../utils/textChips.js'
import { siteNameFromUrl } from '../../utils/siteName.js'
import {
  addDraftFiles,
  addDraftLinks,
  EMPTY_DRAFT,
  getDraft,
  prepareDraftMessage,
  removeDraftAttachment,
  removeDraftLink,
  retryDraftAttachment,
  setDraftText,
  setDraftSkill,
  useDrafts,
} from '../../services/chat/drafts.js'
import { hasOpenModals } from '../base/Modal.js'
import { useCommandPalette } from '../palette/paletteState.js'
import { Tooltip } from '../base/Tooltip.js'
import { FlaskConicalIcon } from '../base/icons.js'
import { registerComposer } from './composerAnchor.js'
import { ensureApiKey } from '../settings/settingsDialogState.js'
import { ensureSignedIn } from '../../services/auth/store.js'
import {
  cloudChannelActive,
  getActiveModelId,
  GEMO_CLOUD_PROVIDER_ID,
  setProviderDefaultModel,
  useProviders,
} from '../../services/providers/store.js'
import { recommendModelForQuestion, type ModelRecommendation } from '../../services/chat/modelRecommendation.js'
import { estimateTextTokens } from '../../services/tools/tokenEstimate.js'
import { DragMask, useFileDrop } from './DragMask.js'
import { showToast } from '../base/toastState.js'
import { ACCEPT, useUploads } from '../../services/attachments.js'
import { DraftAttachments } from './DraftAttachments.js'
import { useVoiceInput, type VoiceInputStatus } from './useVoiceInput.js'
import { VoiceButton } from './VoiceButton.js'
import { VoiceRecorder } from './VoiceRecorder.js'
import { ModelPicker } from './ModelPicker.js'
import { EffortControl } from '../session/EffortControl.js'
import { resolveComposerDir } from './composerBidi.js'
import {
  closeComposerPanel,
  registerComposerPanelSlot,
  setComposerPanel,
  toggleComposerPanel,
  useComposerPanel,
} from './composerPanelState.js'
import { useTranslate } from '../../i18n/index.js'
import styles from './ChatInput.module.css'

export const ChatInput = memo(function ChatInput({ sessionId }: { sessionId: string | null }) {
  return <Input key={sessionId === null ? 'new' : `session:${sessionId}`} sessionId={sessionId} />
})



const Input = ({ sessionId }: { sessionId: string | null }) => {
  const t = useTranslate()
  const draft = useDrafts((state) => state.drafts.get(sessionId) ?? EMPTY_DRAFT)
  const { text, attachments } = draft
  const draftLinks = draft.links ?? []
  const setText = (value: string) => setDraftText(sessionId, value)
  const draftReady = useUploads((state) => prepareDraftMessage(draft, state.tasks) !== null)
  const streaming = useChatStore(
    (state) => sessionId !== null && Object.hasOwn(state.streaming, sessionId)
  )
  /* v2.2 — سطر حالة «Generating response…» أُزيل من صندوق الإرسال من
     الجذور (أمر المستخدم: يظهر مرتين). الحالة الحية مصدرها الوحيد الآن
     منطقة الرد: رأس الخط الزمني + صفا التفكير/الأدوات (ReplyArea)،
     وصندوق الإرسال يكتفي بزر الإيقاف. */
  const importingHistory = useChatStore((state) => state.importingHistory)
  const isMobile = useIsMobile()
  useIntegrations((state) => state.plugins)
  /* v0.7.4 — مهارات مركز المهارات المفعّلة فقط: مصدر لوحة «/». عند تفعيلها
     كلها نعيد مرجع المتجر نفسه (مستقر)؛ وإلا فلترة مفعّلة فقط. */
  const skills = useIntegrations((state) => state.skills)
  const enabledSkills = useMemo(
    () => (skills.every((skill) => skill.enabled) ? skills : skills.filter((skill) => skill.enabled)),
    [skills]
  )
  const voiceEnabled = isPluginEnabled('plugin-voice-input')
  /* v2.8 (أمر «رح تصير photo and document and camera») — ثلاثة مداخل
     إرفاق منفصلة: معرض الصور، المستندات، الكاميرا — كل واحد بمنتقٍ خاص
     فيفتح ما يريده المستخدم مباشرة، بلا قائمة وسيطة داخل النظام. */
  const photoInputRef = useRef<HTMLInputElement>(null)
  const docInputRef = useRef<HTMLInputElement>(null)
  const cameraInputRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const togglesRef = useRef<HTMLDivElement>(null)
  const panelOpen = useComposerPanel((state) => state.open)
  const panel = useComposerPanel((state) => state.panel)
  const plusOpen = panelOpen && panel === 'attach'
  /* إقفال لوحة المودل/الجهد الداخلية عند مغادرة الصندوق (تبديل جلسة مثلاً). */
  useEffect(() => () => setComposerPanel(null), [])
  const mirrorRef = useRef<HTMLDivElement>(null)
  const caretMarkerRef = useRef<HTMLSpanElement>(null)
  const composerRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    registerComposer(composerRef.current)
    return () => registerComposer(null)
  }, [])
  const [caret, setCaret] = useState(0)
  /* ---------- T2-#29 — توصية نموذج حسب نوع المهمة (من القدرات المعلَنة) ----------
     حساب مؤجّل (600ms) فوق المسودة: لا يعمل على كل ضغطة مفتاح، ولا يشترك في
     كائن الجلسة المتغير مع كل دفعة بث — فقط عدد الرسائل (رقم) يقود إعادة
     تقدير حجم السجل، والقراءة الفعلية تتم لمرة واحدة عبر getState غير التفاعلي. */
  const messagesLength = useChatStore(
    (state) => (sessionId ? (state.sessionCache[sessionId]?.messages.length ?? 0) : 0)
  )
  const providers = useProviders((state) => state.providers)
  const activeProviderId = useProviders((state) => state.activeId)
  const [recommendDismissed, setRecommendDismissed] = useState<string | null>(null)
  const [debouncedDraft, setDebouncedDraft] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedDraft(text), 600)
    return () => clearTimeout(timer)
  }, [text])
  const recommendation: ModelRecommendation | null = useMemo(() => {
    const active = providers.find((item) => item.id === activeProviderId)
    if (!active || active.id === GEMO_CLOUD_PROVIDER_ID || active.kind !== 'openai') {
      return null
    }
    if (messagesLength === 0 && debouncedDraft.trim().length < 24 && attachments.length === 0) {
      return null
    }
    const historyTokens = (() => {
      if (!sessionId || messagesLength === 0) {
        return 0
      }
      const session = useChatStore.getState().sessionCache[sessionId]
      if (!session) {
        return 0
      }
      let chars = 0
      for (const message of session.messages) {
        if (message.role === 'user') {
          chars += message.content.length
        } else {
          for (const block of message.blocks) {
            if (block.type === 'text' && !block.isTemplate && !block.isDelivery) {
              chars += block.text.length
            }
          }
        }
      }
      /* تقدير على عيّنة ممثلة ثم تحجيم خطي — لا بناء سلسلة عملاقة */
      const SAMPLE = 20_000
      if (chars <= SAMPLE) {
        return estimateTextTokens('d'.repeat(chars))
      }
      return Math.round(estimateTextTokens('d'.repeat(SAMPLE)) * (chars / SAMPLE))
    })()
    return recommendModelForQuestion({
      draftText: debouncedDraft,
      imageAttachmentCount: attachments.filter((item) => item.isImage).length,
      historyTokens,
      currentModelId: getActiveModelId(),
      models: active.models.map((model) => ({
        id: model.id,
        ready: model.ready !== false,
        contextLength: model.contextLength ?? null,
        inputModalities: model.inputModalities ?? null,
      })),
    })
  }, [providers, activeProviderId, messagesLength, debouncedDraft, attachments, sessionId])
  const visibleRecommendation =
    recommendation &&
    `${recommendation.reason}:${recommendation.modelId}` !== recommendDismissed
      ? recommendation
      : null
  const acceptRecommendation = () => {
    if (!visibleRecommendation || !activeProviderId) {
      return
    }
    setProviderDefaultModel(activeProviderId, visibleRecommendation.modelId)
    setRecommendDismissed(`${visibleRecommendation.reason}:${visibleRecommendation.modelId}`)
  }
  const [palettePos, setPalettePos] = useState<{ bottom: number; left: number; width?: number } | null>(
    null
  )
  const [composing, setComposing] = useState(false)

  /* v2.14 — لوحة أوسمة «@» أُزيلت من الجذور (أمر المستخدم): Deep Research
     صار مفتاح Settings → General → Web search + طلبات نصية صريحة، لا مدخل
     في الصندوق. المتبقي هنا هو لوحة «/» للمهارات المفعّلة فقط. */
  /* ---------- v0.7.4 — لوحة «/» للمهارات المفعّلة ---------- */
  const [slashDismissed, setSlashDismissed] = useState<string | null>(null)
  const slashState = readSlashState(text, caret)
  const slashSkills = useMemo(
    () => (slashState ? filterSkills(enabledSkills, slashState.query) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [slashState?.query, slashState?.start, enabledSkills]
  )
  const slashVisible =
    slashState !== null &&
    slashSkills.length > 0 &&
    slashDismissed !== `${slashState.start}:${slashState.query}` &&
    !importingHistory
  const [slashIndex, setSlashIndex] = useSlashIndex(slashSkills.length)
  const anyPaletteVisible = slashVisible

  const [palettePhase, setPalettePhase] = useState<'closed' | 'open' | 'closing'>('closed')
  const lastPalettePos = useRef<{ bottom: number; left: number; width?: number } | null>(null)
  const lastSlashSkills = useRef<Skill[]>([])
  if (slashVisible) {
    lastSlashSkills.current = slashSkills
    if (palettePos) {
      lastPalettePos.current = palettePos
    }
  }
  useEffect(() => {
    if (anyPaletteVisible) {
      setPalettePhase('open')
      return
    }
    setPalettePhase((phase) => (phase === 'open' ? 'closing' : phase))
    const timer = setTimeout(() => setPalettePhase('closed'), 180)
    return () => clearTimeout(timer)
  }, [anyPaletteVisible])

  useLayoutEffect(() => {
    const marker = caretMarkerRef.current
    const mirror = mirrorRef.current
    if (!anyPaletteVisible || !marker || !mirror) {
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
  }, [anyPaletteVisible, text, caret])

  /* v0.7.4 — اختيار مهارة من لوحة «/»: يُزال نص «/…» وتُثبّت شريحة المهارة
     (نفس مسار «Try skill» فتظهر في صندوق الإرسال وتُرسل مع الرسالة). */
  const selectSkill = (skill: Skill) => {
    const fragment = slashState
    if (fragment) {
      const next = text.slice(0, fragment.start) + text.slice(fragment.end)
      setSlashDismissed(null)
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
    setDraftSkill(sessionId, { id: skill.id, name: skill.name })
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

  const acceptFiles = (files: File[]): boolean => {
    if (files.length === 0 || useChatStore.getState().importingHistory || !ensureApiKey()) {
      return false
    }
    const error = addDraftFiles(sessionId, files, useSettings.getState().apiKey ?? '')
    if (error) {
      showToast(error)
      return false
    }
    return true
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

  /* v3.4 — التسجيل المدمج (مرجع كلود): قرص الموجة الأسود = جلسة صوت مع
     إرسال تلقائي، والمايك العادي = إملاء في الحقل فقط. زر الإيقاف داخل
     شريط التسجيل ينهي الجلسة بلا إرسال، والسهم الأسود يرسل فوراً. */
  const voiceModeSendRef = useRef(false)
  const voiceSendPendingRef = useRef(false)
  const voice = useVoiceInput((transcript) => {
    const textarea = textareaRef.current
    const current = getDraft(sessionId).text
    const start = textarea?.selectionStart ?? current.length
    const end = textarea?.selectionEnd ?? current.length
    setText(current.slice(0, start) + transcript + current.slice(end))
    /* الإملاء الحي يسلّم النص النهائي بعد عودة الحالة idle أحياناً — إن
       ضغط المستخدم السهم الأسود أثناء التسجيل نرسل الآن بعد تثبيت النص. */
    if (voiceSendPendingRef.current) {
      voiceSendPendingRef.current = false
      voiceModeSendRef.current = false
      const ready = prepareDraftMessage(getDraft(sessionId), useUploads.getState().tasks)
      if (ready && ready.text.trim().length > 0 && ensureApiKey()) {
        sendMessage(sessionId)
      }
    }
    requestAnimationFrame(() => {
      textarea?.focus({ preventScroll: true })
      textarea?.setSelectionRange(start + transcript.length, start + transcript.length)
    })
  })
  const previousVoiceStatus = useRef<VoiceInputStatus>('idle')
  useEffect(() => {
    const previous = previousVoiceStatus.current
    previousVoiceStatus.current = voice.status
    if (!voiceModeSendRef.current || previous === 'idle' || voice.status !== 'idle') {
      return
    }
    const ready = prepareDraftMessage(getDraft(sessionId), useUploads.getState().tasks)
    if (ready && ready.text.trim().length > 0) {
      voiceModeSendRef.current = false
      voiceSendPendingRef.current = false
      if (ensureApiKey()) {
        sendMessage(sessionId)
      }
    }
  }, [voice.status, sessionId])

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

  /* v3.4 — بدء جلسة الصوت: autoSend=false للإملاء في الحقل فقط، وtrue
     لقرص الموجة الأسود (يرسل النص تلقائياً عند نهاية الجلسة). */
  const startVoice = (autoSend: boolean) => {
    if (!voice.available) {
      return
    }
    if (cloudChannelActive() && !ensureSignedIn()) {
      showToast({ key: 'authNeedToSignIn', type: 'error' })
      return
    }
    if (!useChatStore.getState().importingHistory && ensureApiKey()) {
      voiceModeSendRef.current = autoSend
      voiceSendPendingRef.current = false
      void voice.toggle()
    }
  }

  /* v3.4 — السهم الأسود أثناء التسجيل: يوقف التسجيل ويرسل النص فوراً. */
  const sendWhileRecording = () => {
    if (!recording) {
      return
    }
    voiceModeSendRef.current = true
    voiceSendPendingRef.current = true
    void voice.toggle()
  }

  /* v3.4 — زر الإيقاف: ينهي التسجيل دون إرسال (النص يبقى في الحقل). */
  const stopRecording = () => {
    voiceModeSendRef.current = false
    voiceSendPendingRef.current = false
    void voice.toggle()
  }

  /* v3.4 — زر ×: إلغاء تام بلا أي نص. */
  const cancelRecording = () => {
    voiceModeSendRef.current = false
    voiceSendPendingRef.current = false
    voice.cancel()
  }

  useEffect(() => {
    if (voiceActive) {
      closeComposerPanel()
    }
  }, [voiceActive])

  const [composerFocused, setComposerFocused] = useState(false)
  const [composerPressed, setComposerPressed] = useState(false)
  const sendingRef = useRef(false)

  /* v0.7.7 / PromptBox v3 — النمو الحقيقي لصندوق الإدخال: ارتفاع textarea
     يُقاس من scrollHeight بعد كل تغيير نص/تركيز، حتى سقف 200px (~8 أسطر)
     — مطابق تماماً لسقف max-height في CSS — ثم يمرّر داخلياً. لا مقاس
     ثابت ولا قصّ أثناء الكتابة. */
  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) {
      return
    }
    textarea.style.height = 'auto'
    textarea.style.height = `${Math.min(textarea.scrollHeight, 200)}px`
  }, [text, composerFocused, streaming, voiceActive, composing])

  // الجولة 13 — مفتاح Esc يوقف البث من أي مكان: كان يعيش داخل لسان «Stop
  // generating» العائم الذي حُذف بقرار «اول شي هذه زيله Stop generating» —
  // الاختصار وظيفة حقيقية وليست شكلًا، فانتقل إلى صندوق الإرسال نفسه بنفس
  // قواعد الحراسة (لا إيقاف داخل حقول الكتابة أو النوافذ أو لوحة الأوامر).
  useEffect(() => {
    if (!streaming || sessionId === null) {
      return
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || hasOpenModals() || useCommandPalette.getState().open) {
        return
      }
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable ||
          target.closest('[role="dialog"], [role="menu"]'))
      ) {
        return
      }
      
      stopReply(sessionId)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [streaming, sessionId])

  const canSend = !importingHistory && voice.status === 'idle' && draftReady
  // v0.6.1 second pass（«نفس نمط كلود: صندوق فارغ = مايك، كتبت = زر ارسال»）:
  // 右侧动作槽单一化 —— 有内容才显示发送键，空框时显示麦克风；切换走同槽换装动画。
  const streamingStop = streaming && sessionId && !draftReady
  const hasDraftContent = text.trim().length > 0 || attachments.length > 0 || draftLinks.length > 0
  const queuedThisSession = useQueuedSends((state) => (sessionId !== null && Object.hasOwn(state.items, sessionId)) || false)
  const queuedDraft = useQueuedSends((state) => (sessionId !== null ? state.snapshots[sessionId] : undefined))
  const docDir = typeof document !== 'undefined' ? document.documentElement.dir || undefined : undefined
  const placeholderText = t('chatInputPlaceholderUnified')
  const composerDir = resolveComposerDir(text, placeholderText, docDir)
  const voiceDir = resolveComposerDir(voice.interim || text, placeholderText, docDir)

  const send = () => {
    if (sendingRef.current) {
      return
    }
    closeComposerPanel()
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
    sendingRef.current = true
    try {
      if (!ensureApiKey() || !sendMessage(sessionId)) {
        return
      }
    } finally {
      queueMicrotask(() => {
        sendingRef.current = false
      })
    }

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
    <div
      className={styles.host}
      data-composer-focus={composerFocused ? '' : undefined}
      data-composer-pressed={composerPressed ? '' : undefined}
    >
      {queuedThisSession && sessionId ? (
        <div className={styles.queuedTray} role="status" aria-live="polite">
          <div className={styles.queuedLead}>
            <span className={styles.queuedIcon} aria-hidden>
              <Clock size={14} strokeWidth={1.9} />
            </span>
            <span className={styles.queuedLabel}>{t('queuedSendLabel')}</span>
            <span className={styles.queuedSep} aria-hidden>
              ·
            </span>
            <span className={styles.queuedText} dir="auto">
              {previewQueuedDraft(
                queuedDraft?.text ?? text,
                queuedDraft?.attachments.length ?? attachments.length
              ) || t('queuedSendChip')}
            </span>
          </div>
          <div className={styles.queuedActions}>
            <button
              type="button"
              className={styles.queuedBtn}
              onClick={() => {
                editQueuedSend(sessionId)
                requestAnimationFrame(() => {
                  const el = textareaRef.current
                  if (el) {
                    el.focus({ preventScroll: true })
                    el.setSelectionRange(el.value.length, el.value.length)
                  }
                })
              }}
            >
              {t('queuedSendEdit')}
            </button>
            <button
              type="button"
              className={clsx(styles.queuedBtn, styles.queuedBtnPrimary)}
              onClick={() => {
                if (streaming) {
                  stopReply(sessionId)
                } else {
                  dequeueQueuedSend(sessionId)
                }
              }}
            >
              {t('queuedSendNow')}
            </button>
            <button
              type="button"
              className={styles.queuedCancel}
              onClick={() => discardQueuedSend(sessionId)}
            >
              {t('queuedSendCancel')}
            </button>
          </div>
        </div>
      ) : null}
    <div
      ref={composerRef}
      className={clsx(styles.wrapper, sessionId === null ? styles.home : styles.session)}
      onPointerDown={() => setComposerPressed(true)}
      onPointerUp={() => setComposerPressed(false)}
      onPointerCancel={() => setComposerPressed(false)}
      onPointerLeave={() => setComposerPressed(false)}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          textareaRef.current?.focus({ preventScroll: true })
        }
      }}
    >
      <DraftAttachments items={attachments} onRetry={retryFile} onRemove={removeFile} />
      {}
      {/* v0.6.1 second pass（«مثل Set up my Knowledge تبع كلود بي دقه، شغاله موحده مش وهمي»）:
          工具 / 技能 chip 从底部工具行迁入发送框内部 —— 位于附件行之下、输入行之上的
          独立一行（Claude 2026 同款布局），浅灰描边外壳 + 同一几何 + 同一动效。 */}
      {!voiceActive && (draft.skill || draftLinks.length > 0) ? (
        <div className={styles.chipRow}>
          {draft.skill ? (
            <ActiveSkillChip name={draft.skill.name} onRemove={() => setDraftSkill(sessionId, null)} />
          ) : null}
          {draftLinks.map((url) => (
            <ComposerLinkChip
              key={url}
              url={url}
              onRemove={() => removeDraftLink(sessionId, url)}
            />
          ))}
        </div>
      ) : null}
      {}
      {/* T2-#29 — توصية نموذج من القدرات المعلَنة (رؤية/سياق طويل):
          صف واحد خفيف فوق حقل الإدخال، يختفي بأزراره ولا يظهر إلا بسبب
          ملموس قابل للتحقق. */}
      {visibleRecommendation && !streaming && !anyPaletteVisible ? (
        <div className={styles.recommendRow} role="status">
          <span className={styles.recommendText}>
            {visibleRecommendation.reason === 'vision'
              ? t('recommendModelVision', { model: visibleRecommendation.modelId })
              : t('recommendModelLongContext', { model: visibleRecommendation.modelId })}
          </span>
          <button
            type="button"
            className={styles.recommendAccept}
            onClick={acceptRecommendation}
          >
            {t('recommendModelSwitch')}
          </button>
          <button
            type="button"
            className={styles.recommendDismiss}
            aria-label={t('recommendModelDismiss')}
            onClick={() =>
              setRecommendDismissed(
                `${visibleRecommendation.reason}:${visibleRecommendation.modelId}`
              )
            }
          >
            <X className={styles.recommendDismissIcon} />
          </button>
        </div>
      ) : null}
      {voiceActive ? (
        <>
          <div className={styles.voiceLine} dir={voiceDir} role="status" aria-live="polite">
            <span
              dir={voiceDir}
              className={clsx(
                styles.voiceLineText,
                !(voice.interim || text) && styles.voiceLinePlaceholder
              )}
            >
              {recording
                ? voice.interim || text || placeholderText
                : t('voiceRecorderTranscribing')}
            </span>
          </div>
          <VoiceRecorder
            status={voice.status}
            seconds={voice.seconds}
            getAnalyser={voice.getAnalyser}
            onCancel={cancelRecording}
            onStop={stopRecording}
            onSend={sendWhileRecording}
            sendDisabled={!recording}
          />
        </>
      ) : null}
      {/* v-next — لوحات المودل/الجهد الداخلية: slot داخل الصندوق نفسه؛
          التمدد/الانكماش بحركة grid على .inlinePanel (سلايد، بلا نافذة عائمة). */}
      <div
        className={clsx(
          styles.inlinePanel,
          panel === 'attach' && styles.inlinePanelAttach,
          panelOpen && styles.inlinePanelOpen
        )}
      >
        <div className={styles.inlinePanelInner}>
          <div ref={registerComposerPanelSlot} className={styles.inlinePanelSlot} />
        </div>
      </div>
      {!voiceActive ? (
      <div className={styles.composerRow}>
      <div ref={togglesRef} className={styles.toggles}>
        <Tooltip content={plusOpen ? undefined : t('plusToolsLabel')}>
          <button
            type="button"
            className={clsx(styles.plusButton, plusOpen && styles.plusButtonOpen)}
            aria-label={t('plusToolsLabel')}
            aria-haspopup="listbox"
            aria-expanded={plusOpen}
            disabled={importingHistory}
            onClick={() => toggleComposerPanel('attach')}
          >
            <PlusIcon className={styles.plusIcon} aria-hidden />
          </button>
        </Tooltip>
        {/* R11 — منتقي النموذج بجوار «+» مباشرة داخل الصندوق */}
        <ModelPicker positionAnchor={composerRef} />
        <EffortControl positionAnchor={composerRef} />
      </div>
      <div className={styles.textareaWrapper}>
        <textarea
          ref={textareaRef}
          data-chat-input
          dir={composerDir}
          className={clsx(styles.textarea, composing && styles.textareaComposing)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={(event) => {
            setComposing(false)
            setCaret(event.currentTarget.selectionStart)
          }}
          onFocus={() => setComposerFocused(true)}
          onBlur={() => {
            setComposerFocused(false)
            setComposerPressed(false)
          }}
          placeholder={t('chatInputPlaceholderUnified')}
          rows={1}
          autoFocus={!isMobile}
          disabled={importingHistory}
          value={text}
          onChange={(event) => {
            const nextVal = event.target.value
            const nextCaret = event.target.selectionStart
            // Convert completed URLs (followed by whitespace) into compact site chips.
            if (/\s/.test(nextVal) && /https?:\/\/|www\.|\.[a-z]{2,}/i.test(nextVal)) {
              const { urls, rest } = extractUrlsFromText(nextVal, { requireBoundary: true })
              if (urls.length > 0) {
                addDraftLinks(sessionId, urls)
                setText(rest)
                const caretNext = Math.min(nextCaret, rest.length)
                setCaret(caretNext)
                requestAnimationFrame(() => {
                  textareaRef.current?.setSelectionRange(caretNext, caretNext)
                })
                return
              }
            }
            setText(nextVal)
            setCaret(nextCaret)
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
            /* v-next: Escape يقفل لوحة المودل/الجهد الداخلية قبل أي اختصار ثاني. */
            if (event.key === 'Escape' && panelOpen) {
              event.preventDefault()
              event.stopPropagation()
              closeComposerPanel()
              return
            }
            /* v2.14 — لوحة «/» للمهارات: نفس الاختصارات مع التفاف دائري
               (لوحة أوسمة @ أُزيلت من الجذور مع كل مفاتيحها). */
            if (slashVisible) {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setSlashIndex((slashIndex + 1) % slashSkills.length)
                return
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault()
                setSlashIndex((slashIndex - 1 + slashSkills.length) % slashSkills.length)
                return
              }
              if (
                (event.key === 'Enter' || event.key === 'Tab') &&
                !event.nativeEvent.isComposing &&
                event.keyCode !== 229
              ) {
                event.preventDefault()
                selectSkill(slashSkills[Math.min(slashIndex, slashSkills.length - 1)])
                return
              }
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                if (slashState) {
                  setSlashDismissed(`${slashState.start}:${slashState.query}`)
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
              return
            }
            const pasted = event.clipboardData.getData('text/plain')
            if (pasted && shouldConvertPasteToFile(pasted)) {
              event.preventDefault()
              const { file, name, lines } = createPastedTextFile(pasted)
              if (acceptFiles([file])) {
                showToast({
                  key: 'pasteConvertedToast',
                  params: { name, lines },
                })
              }
              return
            }
            if (pasted && /https?:\/\/|www\.|(?:[a-z0-9-]+\.)+(?:com|net|org|io|dev|ai|app|co|me|edu|gov|info|xyz|online|site|tech|store|shop|cloud|news|page|art|design|media|blog|us|uk|eg|sa|fm|tv|gg|so|sh)\b/i.test(pasted)) {
              const { urls, rest } = extractUrlsFromText(pasted)
              if (urls.length > 0) {
                event.preventDefault()
                addDraftLinks(sessionId, urls)
                if (rest) {
                  const target = event.currentTarget
                  const start = target.selectionStart ?? text.length
                  const end = target.selectionEnd ?? text.length
                  const merged = `${text.slice(0, start)}${rest}${text.slice(end)}`
                  setText(merged)
                  const nextPos = start + rest.length
                  setCaret(nextPos)
                  requestAnimationFrame(() => {
                    target.setSelectionRange(nextPos, nextPos)
                  })
                }
              }
            }
          }}
        />
        {}
        {/* R11 (أمر «صلح مشاكل كتابه»): dir=auto على الحقل والمرآة معاً —
            النص العربي يستقر يميناً أثناء الكتابة والإنجليزية يساراً، بلا
            علامات ترقيم معكوسة، والمرآة تتبع نفس الاتجاه فبلا انزياح
            إبراز عند فتح لوحات @ و/. */}
        <div
          ref={mirrorRef}
          dir={composerDir}
          className={clsx(styles.mirror, styles.mirrorHighlight, composing && styles.mirrorHidden)}
          aria-hidden
        >
          {anyPaletteVisible && slashState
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
      <div className={styles.right}>
        {/* v2.8 — ثلاثة مداخل إرفاق: الصور، المستندات، الكاميرا */}
        <input
          ref={photoInputRef}
          type="file"
          multiple
          hidden
          accept="image/*"
          onChange={(event) => {
            acceptFiles(Array.from(event.target.files ?? []))
            event.target.value = ''
          }}
        />
        <input
          ref={docInputRef}
          type="file"
          multiple
          hidden
          accept={`${ACCEPT},.zip`}
          onChange={(event) => {
            acceptFiles(Array.from(event.target.files ?? []))
            event.target.value = ''
          }}
        />
        <input
          ref={cameraInputRef}
          type="file"
          hidden
          accept="image/*"
          capture="environment"
          onChange={(event) => {
            acceptFiles(Array.from(event.target.files ?? []))
            event.target.value = ''
          }}
        />
        {streamingStop ? (
          <button
            key="stop"
            type="button"
            className={clsx(styles.stopButton, styles.actionSwap)}
            aria-label={t('chatInputStopButtonTooltip')}
            onClick={() => {
              stopReply(sessionId)
            }}
          >
            <StopSquareIcon />
          </button>
        ) : hasDraftContent ? (
          <button
            key="send"
            type="button"
            className={clsx(styles.sendButton, styles.actionSwap, !canSend && styles.disabled)}
            aria-label={t('send')}
            aria-disabled={!canSend}
            onClick={send}
          >
            <SendArrowIcon />
          </button>
        ) : voiceEnabled ? (
          <span key="voice-pair" className={clsx(styles.actionSwap, styles.voicePair)}>
            <VoiceButton
              status={voice.status}
              disabled={!voice.available}
              seconds={voice.seconds}
              onClick={() => startVoice(false)}
            />
            <button
              type="button"
              className={clsx(styles.voiceButton, !voice.available && styles.disabled)}
              aria-label={t('voiceInputAutoSend')}
              aria-disabled={!voice.available}
              onClick={() => startVoice(true)}
            >
              <VoiceWaveIcon />
            </button>
          </span>
        ) : (
          <button
            key="send-empty"
            type="button"
            className={clsx(styles.sendButton, styles.actionSwap, styles.disabled)}
            aria-label={t('send')}
            aria-disabled="true"
          >
            <SendArrowIcon />
          </button>
        )}
      </div>
      </div>
      ) : null}
      {}
      {/* v0.7.4 — لوحة «/»: مهارات مفعّلة فقط، فلترة حية، تحديد بالأسهم/Enter */}
      {palettePhase !== 'closed' && lastPalettePos.current ? (
        <SkillSlashPalette
          skills={slashSkills.length > 0 ? slashSkills : lastSlashSkills.current}
          activeIndex={Math.min(slashIndex, Math.max(slashSkills.length - 1, 0))}
          position={palettePos ?? lastPalettePos.current}
          closing={palettePhase === 'closing'}
          onHover={setSlashIndex}
          onSelect={selectSkill}
          onClose={() => {
            if (slashState) {
              setSlashDismissed(`${slashState.start}:${slashState.query}`)
            }
          }}
        />
      ) : null}
      {}
      {}
      {panel === 'attach' ? (
        <PlusToolsPopover
          positionAnchor={composerRef}
          onPick={(kind) => {
            if (useChatStore.getState().importingHistory || !ensureApiKey()) {
              return
            }
            if (kind === 'photo') {
              photoInputRef.current?.click()
            } else if (kind === 'document') {
              docInputRef.current?.click()
            } else {
              cameraInputRef.current?.click()
            }
          }}
          onClose={closeComposerPanel}
        />
      ) : null}
      {dragging ? <DragMask /> : null}
    </div>
    </div>
  )
}

/** 发送箭头 —— 精确重绘（用户命令 «حرف تبع ارسال بي دقه صلحها»）：
 * 2.2 圆头描边 + 光学对中（0.5px 视觉下沉补偿），替换 lucide 默认箭头。 */
/** v3.4 — أيقونة الصوت (نمط كلود): أعمدة موجة داخل القرص الأسود. */
const VoiceWaveIcon = () => (
  <svg
    className={styles.voiceWaveIcon}
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="currentColor"
    aria-hidden
  >
    <rect x="2.6" y="9.5" width="2.6" height="5" rx="1.3" />
    <rect x="6.8" y="6.2" width="2.6" height="11.6" rx="1.3" />
    <rect x="11" y="3" width="2.6" height="18" rx="1.3" />
    <rect x="15.2" y="6.2" width="2.6" height="11.6" rx="1.3" />
    <rect x="19.4" y="9.5" width="2.6" height="5" rx="1.3" />
  </svg>
)

/** v3.4 — مربع الإيقاف الداكن داخل الدائرة الرمادية (مرجع الصورة). */
const StopSquareIcon = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
    <rect x="2.5" y="2.5" width="11" height="11" rx="2.8" />
  </svg>
)

const SendArrowIcon = () => (
  <svg
    className={styles.sendIcon}
    width="20"
    height="20"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2.4}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
  >
    <path d="M12 19V5" />
    <path d="m5.5 11.5 6.5-6.5 6.5 6.5" />
  </svg>
)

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

const ComposerLinkChip = ({ url, onRemove }: { url: string; onRemove: () => void }) => {
  const t = useTranslate()
  const siteName = siteNameFromUrl(url)
  return (
    <span className={styles.linkChip} dir="ltr">
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        title={url}
        className={styles.linkChipAnchor}
        onClick={(event) => event.stopPropagation()}
      >
        <span className={styles.linkChipFavicon} aria-hidden>
          <SiteFavicon url={url} className={styles.linkChipImg} size={13} />
        </span>
        <span className={styles.linkChipName}>{siteName}</span>
      </a>
      <button
        type="button"
        className={styles.linkChipRemove}
        aria-label={`${siteName} — ${t('toolChipRemove')}`}
        title={t('toolChipRemove')}
        onClick={(event) => {
          event.stopPropagation()
          onRemove()
        }}
      >
        <X size={11} strokeWidth={2} aria-hidden />
      </button>
    </span>
  )
}
