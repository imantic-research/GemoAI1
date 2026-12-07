import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import clsx from 'clsx'
// v1.47.0：ImageViewer 全屏查看器（Portal）+ 完成态图片卡重构
import { memo, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
// v1.45.0（用户铁律 «انت ماتعود نرسم ايقونات — استعمل مكتبات رتقيه»）：图片卡图标
// 全部来自 lucide-react（与欢迎页 / Composer 同一家族），绝不自绘 SVG。
// v1.47.0：View/Download/Regenerate/Copy-link 行已按用户命令移除 —— ExternalLink/Link2 退场；Maximize2 加入。
import { Ban, Download, ImageOff, Maximize2, RefreshCw } from 'lucide-react'
import { IconButton } from '../base/IconButton.js'
import { IconCloseOutline16 } from '../base/icons.js'
import type { AssistantMessage } from '../../services/chat/types.js'
import {
  type ReplyView,
  type Source,
  type Step,
} from '../../services/chat/view.js'
// v1.18.0（用户命令根治）：نشاط الوكيل بلا صناديق ولا تايملاين — AgentLiveActivity
// يحلّ محل الصندوقين القابلين للطي وخط النقاط نهائيًا: أسطر نص حية بأيقونات متحركة،
// تفاصيل بالنقر inline، طي «Show N earlier steps»، وضع «كلام فقط» بعدّاداته.
import { SquaresLoader } from '@/components/ui/squares-loader.js'
import { ShineText } from '@/components/ui/ShineText.js'
import { InteractiveProvider } from './InteractiveCards.js'
// v1.21.0 (user spec Parts 1–12): GemoActivityTimeline replaces AgentLiveActivity —
// عقد عرض موحّد من أحداث حقيقية: رأس نشاط واحد، ملفات مواطن أولى، تجميع ذكي،
// ملخص إنجاز حقيقي، وفصل كامل بين نمط Chat المدمج ونمط Agent الكامل.
import { GemoActivityTimeline } from '../agent/trace/GemoActivityTimeline.js'
import { useAgentLiveStatus } from '../agent/trace/agentLiveStatus.js'
import { AgentTracePlan } from '../agent/trace/AgentTracePlan.js'
import { ConnectionAppIcon } from '../settings/connectionIcons.js'
import { getAppDefinition, type ConnectionApp } from '../../services/integrations/appConnections.js'
import { openPage } from '../../services/nav.js'
import { getActiveModelEffort } from '../../services/providers/store.js'
import { regenerateImage, useImageRegen, useChatStore } from '../../services/chat/store/index.js'
import styles from './ReplyArea.module.css'

/**
 * ReplyArea（v1.7.0 · 实时执行状态行）:
 * - 首帧骨架：SquaresLoader + ShineText（用户指定的 btn-shine 扫光，1:1 关键帧）
 *   —— 标题不再是静态「Thinking」，而是真实引擎相位（Working through your
 *   question · High），配合慢数据诚实提示；
 * - 唯一 AgentFlow：思考与工作步骤按真实顺序混排（ChainOfThought 头部）——
 *   流头标题接入 useAgentLiveStatus（相位机 + 步骤推导单一真源），运行标题
 *   全部走 shine 扫光；轮间间隙不再塌缩成「已完成」（deriveFlowLive 根修）；
 * - 思考/旁白文字行与工作行同列同语言，思考与旁白也走逐字平滑流（v1.7.0）；
 * - 智能体会话的分界线自带 Claude 式六辐星芒。
 */
export const ReplyArea = memo(function ReplyArea({
  message,
  view,
  streaming,
  hasResponse,
  sessionId,
}: {
  message: AssistantMessage
  view: ReplyView
  streaming: boolean
  hasResponse: boolean
  sessionId: string
}) {
  const t = useTranslate()
  // v1.5.0：智能体会话判定（分界线星芒用）—— Hook 必须在任何提前 return 之前
  // 订阅（React 规则：每次渲染 Hook 数量一致）。
  // v1.21.0（Part 9 状态权威映射根修）：模式读取与 ChatInput 同源 ——
  // sessions 摘要（始终已加载）优先，sessionCache 兜底；旧实现只读
  // sessionCache，回合中途缓存未热时被判成 chat → Agent 会话丢失分组/摘要。
  const sessionMode = useChatStore(
    (state) =>
      state.sessions.find((summary) => summary.id === sessionId)?.mode ??
      (state.sessionCache[sessionId] as { mode?: 'chat' | 'agent' } | undefined)?.mode
  )
  // v1.7.0：实时执行状态（单一真源）——必须在提前 return 之前调用。
  // v1.21.0：العنوان مربوط بعقد النشاط الموحّد — «Generating response…» يحل محل
  // «Continuing» نهائياً، ولا نص بطيء مضاف فوق العنوان بعد الآن (Part 8).
  const liveStatus = useAgentLiveStatus(sessionId, streaming, view.steps)
  // نمط العرض: جلسة وكيل = خط زمني كامل متصل؛ محادثة عادية = أسطر مدمجة (Part 1)
  // v1.53.0 (محرك واحد): الجلسة قد تكون 'auto' — القرار لكل طلب. النمط يتبع
  // الجولة نفسها: أي خطوات تنفيذ حقيقية تعني عرض خط زمني، وإلا أسطر مدمجة.
  const variant: 'chat' | 'agent' = sessionMode === 'agent' || view.steps.length > 0 ? 'agent' : 'chat'
  // 首帧阶段：请求已发出但还没有任何内容块 —— 全服务商通用骨架屏（سطر عادي بلا إطار）。
  // v1.21.0（Part 8）：البث النصي الخالص (لا بلوكات نشاط) يُبقي المؤشر الوحيد
  // الهادئ «Generating response…» فوق النص المتدفق — لا رسائل انتظار متكررة.
  if (view.steps.length === 0) {
    if (!streaming) {
      return null
    }
    return (
      <div className={styles.area}>
        <div className={clsx('flex items-center gap-2 text-sm text-muted-foreground')}>
          <SquaresLoader />
          <ShineText className="max-w-full truncate">{liveStatus.title}</ShineText>
        </div>
      </div>
    )
  }
  // v1.18.3 عقد عرض صادق: وجود thinking block قادم من المزوّد لا يعني أن المستخدم
  // شغّل التفكير — الرسائل المرسلة مع OFF (والنماذج الهجينة تعيد reasoning_content
  // رغم الإطفاء) تُحجب بلوكاتها في طبقة الاستقبال أصلًا؛ هذا الشرط يبقى مصدر
  // العرض الوحيد: حالة الرسالة وقت الطلب (message.thinking) هي التي تُظهر صف
  // التفكير وسببه — لا بيانات المزوّد تتجاوز اختيار المستخدم.
  const hasThinking = message.thinking === true
  // v1.0.4 思考原因（用户要求「思考箱 + 为什么思考」）：
  // Agent 轮 = 决定用什么工具、按什么顺序执行；普通对话 = 理清问题本身；
  // 选择了力度档位时如实标注当前档位（真实参数，非装饰）。
  // v1.5.0：只在思考进行时作为流头副标题显示（流内活行），完成后不再残留。
  const thinkingReason = (() => {
    // v1.18.0 توحيد التفكير: بطاقة القوة في «لماذا نفكر» فقط والمفتاح ON فعلًا —
    // الإطفاء يعني لا قوة ولا وصف تفكير (صدق كامل مع المفتاح الواحد)
    // v1.18.3: القوة تُقرأ فقط لحالة هذه الرسالة (hasThinking) — لا للإعداد الحي،
    // حتى لا يظهر جيل جديد بقوته بينما الرسالة المعروضة أُرسلت OFF.
    const effort = hasThinking ? getActiveModelEffort() : undefined
    const sessionMode =
      useChatStore.getState().sessions.find((summary) => summary.id === sessionId)?.mode ??
      useChatStore.getState().sessionCache[sessionId]?.mode
    const agentMode = sessionMode === 'agent' || view.steps.some((step) => step.type !== 'thinking')
    const base = agentMode ? t('thinkingReasonAgent') : t('thinkingReasonChat')
    if (!effort) {
      return base
    }
    const effortKey =
      effort === 'minimal'
        ? 'modelEffortMinimal'
        : effort === 'low'
          ? 'modelEffortLow'
          : effort === 'medium'
            ? 'modelEffortMedium'
            : 'modelEffortHigh'
    return `${base} · ${t(effortKey)}`
  })()
  return (
    <InteractiveProvider sessionId={sessionId} messageId={message.id}>
      <div className={styles.area}>
        {/* ---------- v1.21.0 نشاط موحّد بعقد أحداث حقيقي ---------- */}
        <GemoActivityTimeline
          steps={view.steps}
          streaming={streaming}
          variant={variant}
          liveTitle={liveStatus.title}
          thinkingReason={hasThinking ? thinkingReason : undefined}
          messageId={message.id}
          sessionId={sessionId}
          renderPassThrough={(step: Step) => (
            <StepItem
              step={step}
              message={message}
              sources={view.sources}
              streaming={streaming}
              sessionId={sessionId}
            />
          )}
        />
        {/* v1.5.0：为什么思考已并入流头副标题（思考中才显示，完成即消失） */}
        {/* v1.0.6 根治 + v1.5.0 星芒合体：流收尾处一道安静的发丝线（智能体会话
            带六辐星芒标记），之后才是模型正文 —— 「它在想/在做」与「它说」一眼分清 */}
        {hasResponse ? (
          <div className={styles.dividerRow}>
            {sessionMode === 'agent' ? <AnswerStar active={streaming} /> : null}
            <div className={styles.areaDivider} aria-hidden />
          </div>
        ) : null}
      </div>
    </InteractiveProvider>
  )
})

/** Claude 风格回答标记（智能体会话）：六辐细线星芒，生成中缓慢旋转，完成后定格。
 *  v1.5.0 自 AssistantMessage 移入分界线行 —— 与发丝线同排，不再浮空。 */
const AnswerStar = ({ active }: { active: boolean }) => (
  <span className={clsx(styles.answerStar, active && styles.answerStarLive)} aria-hidden>
    <svg viewBox="0 0 20 20">
      <path
        d="M10 2.4v15.2M2.4 10h15.2M4.6 4.6l10.8 10.8M15.4 4.6L4.6 15.4"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  </span>
)

/**
 * 插件授权请求卡片：模型调用了未连接服务的工具 —— 如实展示「连接 {App}」，绝不假装成功（v9.0）
 */
const PluginAuthCard = ({ app, tool }: { app: string; tool: string }) => {
  const t = useTranslate()
  const connectionApp = app as ConnectionApp
  const definition = getAppDefinition(connectionApp)
  return (
    <div className={styles.pluginAuthCard} role="alert">
      <span className={styles.pluginAuthIcon}>
        <ConnectionAppIcon app={connectionApp} />
      </span>
      <div className={styles.pluginAuthText}>
        <span className={styles.pluginAuthTitle}>{t('pluginsAuthCardTitle', { app: t(definition.nameKey) })}</span>
        <span className={styles.pluginAuthBody}>{t('pluginsAuthCardBody', { app: t(definition.nameKey) })}</span>
        {tool ? <span className={styles.pluginAuthTool}>{tool}</span> : null}
      </div>
      <button type="button" className={styles.pluginAuthButton} onClick={() => openPage('plugins')}>
        {t('pluginsAuthCardOpen')}
      </button>
    </div>
  )
}

/**
 * StepItem — v1.18.0: مُمرِّر فقط. كل أسطر النشاط (تفكير/أدوات/مراحل/بحث/خطط)
 * يملكها AgentLiveActivity بلا صناديق؛ ما تبقى هنا بطاقات الانتظار الحقيقية
 * (خطة مسوّدة تحتاج موافقة، تفويض إضافة خدمة) والصور المكتملة.
 */
const StepItem = ({
  step,
  message,
  streaming,
  sessionId,
}: {
  step: Step
  message: AssistantMessage
  sources: Source[]
  streaming: boolean
  sessionId: string
}) => {
  switch (step.type) {
    case 'plan':
      // خطة مسوّدة = بطاقة موافقة حقيقية (تفريق/تحرير/إلغاء) — خارج النشاط دائمًا
      return <AgentTracePlan step={step.block} sessionId={sessionId} isLast={false} />
    case 'plugin_auth':
      return <PluginAuthCard app={step.block.app} tool={step.block.tool} />
    case 'image':
      return <ImageCard step={step} message={message} streaming={streaming} sessionId={sessionId} />
    default:
      return null
  }
}

/**
 * 图片生成卡（v1.45.0 · ChatGPT Images 全套体验从根重建 · 用户规格 1-14）：
 * ① 独立消息内的大占位画布（queued → generating 两态，无假进度、无打字指示器）；
 * ② 画布内：慢漂移彩色光晕（Blur）+ 对角 Shimmer 扫光 + «Creating image ·
 *    May take a moment» + 三粒错峰呼吸点；
 * ③ 完成态：Fade-in 揭示（透明度 + 轻缩放 + blur 6→0）+ 操作行
 *    （查看 / 保存 / 再生成 / 复制链接，lucide 图标）；
 * ④ 失败 / 取消态：安静失败卡 + Try again（同一 prompt 原位重跑，不换服务商）；
 * ⑤ 会话持久化：块随会话 JSON 落库，重开对话完整恢复（规格 11）。
 * 状态推导（零新增字段，全从块形状读出）：
 *   queued = 无 url 且无 startedAt 且不在再生成；generating = 无 url 其余情况；
 *   completed = 有 url；failed = failed 标记或 message.error；cancelled = stopped。
 */
/**
 * 图片生成卡（v1.47.0 · Meta AI 式完成态 · 用户命令 «تزيلهم… لما اضغط عليها تضهر
 * تيقونه تحميل فقط و اقتراحات ميزات ديناميكي مثل meta ai»）：
 * - 完成态：图片本身可点击 → 全屏查看器（Lightbox）：右上 **仅下载图标**（用户
 *   命令：View/Download/Regenerate/Copy-link 操作行整体移除），底部一排
 *   **动态编辑建议 chips**（按 prompt 内容推断主体：人物/动物 → 特写/换背景，
 *   logo/图标 → 扁平化/单色版，风景 → 黄金时刻；人人可得 → 高清/电影光/鲜艳色）；
 *   chip 点击 = 同一管线原位重跑（regenerateImage + 追加编辑指令，同服务商不换家）；
 * - queued → generating 两态画布、失败/取消 Try-again（v1.45 全部保留）。
 */
const IMAGE_SUGGESTION_RULES: {
  test: RegExp
  suggestions: { id: string; instruction: string }[]
}[] = [
  {
    test: /\b(portrait|face|man|woman|person|boy|girl|model|avatar|customer|user)\b|وجه|شخص|فتاة|بورتريه|إنسان|صورة شخصية/i,
    suggestions: [
      { id: 'closeup', instruction: 'tight close-up portrait shot, shallow depth of field, facial details sharp and faithful' },
      { id: 'background', instruction: 'replace the background with a clean softly-blurred studio backdrop, subject unchanged and centered' },
      { id: 'studio', instruction: 'professional studio lighting on the subject, crisp detail, neutral color grade' },
    ],
  },
  {
    test: /\b(cat|dog|animal|bird|owl|lion|horse|pet|kitten|puppy)\b|قطة|قط|كلب|أسد|حيوان|طائر|بومة/i,
    suggestions: [
      { id: 'closeup', instruction: 'tight close-up of the animal, fur texture ultra-detailed, eyes sharp and expressive' },
      { id: 'background', instruction: 'replace the background with a soft natural bokeh scene, the animal unchanged and prominent' },
      { id: 'playful', instruction: 'playful warm tone, gentle rim light, lively composition' },
    ],
  },
  {
    test: /\b(logo|icon|badge|emblem|app icon|brand)\b|شعار|أيقونة|ايقونة|لوجو/i,
    suggestions: [
      { id: 'flat', instruction: 'convert to a clean flat vector-style version, minimal shapes, no gradients' },
      { id: 'mono', instruction: 'monochrome single-color version, pure black on transparent-looking white' },
      { id: 'rounded', instruction: 'modern rounded app-icon style with soft inner shadow and subtle depth' },
    ],
  },
  {
    test: /\b(landscape|sunset|mountain|nature|city|forest|sea|sky|scenery)\b|منظر|طبيعة|جبال|غروب|مدينة|بحر/i,
    suggestions: [
      { id: 'golden', instruction: 'golden hour lighting, warm sun glow, dramatic sky' },
      { id: 'wide', instruction: 'ultra-wide cinematic composition, deep perspective, atmospheric haze' },
      { id: 'vivid', instruction: 'richer vivid color grade, higher dynamic range, crystal clarity' },
    ],
  },
]

/** 人人可得的通用增强（追加在主题建议之后，凑满一排） */
const UNIVERSAL_SUGGESTIONS: { id: string; instruction: string }[] = [
  { id: 'hd', instruction: 'enhance resolution and overall detail, ultra-sharp, high definition' },
  { id: 'cinematic', instruction: 'cinematic lighting, dramatic soft shadows, film-like color grading' },
  { id: 'vibrant', instruction: 'vibrant saturated colors, balanced contrast' },
  { id: 'square', instruction: 'recompose as a perfectly centered square 1:1 composition' },
]

/** 按 prompt 内容推断 4 条动态建议（主题 1-3 条 + 通用补足，确定性输出） */
const imageEditSuggestions = (prompt: string): { id: string; instruction: string }[] => {
  const picked: { id: string; instruction: string }[] = []
  for (const rule of IMAGE_SUGGESTION_RULES) {
    if (rule.test.test(prompt)) {
      for (const suggestion of rule.suggestions) {
        if (picked.length < 3 && !picked.some((item) => item.id === suggestion.id)) {
          picked.push(suggestion)
        }
      }
      if (picked.length >= 3) {
        break
      }
    }
  }
  for (const suggestion of UNIVERSAL_SUGGESTIONS) {
    if (picked.length >= 4) {
      break
    }
    if (!picked.some((item) => item.id === suggestion.id)) {
      picked.push(suggestion)
    }
  }
  return picked.slice(0, 4)
}

/** 全屏查看器：暗色幕布 + 大图 + 仅下载图标 + 动态编辑建议 chips */
const ImageViewer = ({
  url,
  prompt,
  suggestions,
  onApplySuggestion,
  onClose,
}: {
  url: string
  prompt: string
  suggestions: { id: string; instruction: string }[]
  onApplySuggestion: (instruction: string) => void
  onClose: () => void
}) => {
  const t = useTranslate()
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKey, true)
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.body.style.overflow = ''
    }
  }, [onClose])
  const download = () => {
    const link = document.createElement('a')
    link.href = url
    link.download = 'gemo-image.png'
    link.target = '_blank'
    link.rel = 'noreferrer'
    link.click()
  }
  return createPortal(
    <div className={styles.imageViewer} role="dialog" aria-modal="true" aria-label={prompt || 'AI image'} onClick={onClose}>
      <div className={styles.imageViewerBar}>
        <IconButton
          icon={<IconCloseOutline16 />}
          tooltip={t('close')}
          onClick={onClose}
        />
        {/* 用户命令：点击图片 → 只出现下载图标（无 View/Regenerate/Copy 行） */}
        <IconButton
          icon={<Download size={16} strokeWidth={1.8} />}
          tooltip={t('imageDownloadAction')}
          onClick={download}
        />
      </div>
      <img className={styles.imageViewerImg} src={url} alt={prompt || 'AI generated image'} onClick={(event) => event.stopPropagation()} />
      <div className={styles.imageViewerChips} onClick={(event) => event.stopPropagation()}>
        {suggestions.map((suggestion) => (
          <button
            key={suggestion.id}
            type="button"
            className={styles.imageSuggestionChip}
            onClick={() => onApplySuggestion(suggestion.instruction)}
          >
            {t(`imageSuggestion_${suggestion.id}` as TranslationKey)}
          </button>
        ))}
      </div>
    </div>,
    document.body,
  )
}

const ImageCard = ({
  step,
  message,
  sessionId,
}: {
  step: Extract<Step, { type: 'image' }>
  message: AssistantMessage
  streaming: boolean
  sessionId: string
}) => {
  const t = useTranslate()
  const block = step.block
  // v1.45.0：再生成运行中状态（store 订阅 —— 同 key 全局唯一真源）
  const regenRunning = useImageRegen(
    (state) => Boolean(state.running[`${message.id}:${step.key}`])
  )
  const hasUrl = block.image.url !== ''
  // v1.47.0：查看器开关 + 应用中的建议 id（chip 运行中给真实反馈）
  const [viewerOpen, setViewerOpen] = useState(false)
  const [activeSuggestion, setActiveSuggestion] = useState<string | null>(null)
  // queued = 占位块还没写 startedAt 且不在再生成；generating = 其余无图状态
  //（startedAt 已写入 / 再生成运行中）—— 两态共用同一画布，仅文案不同
  const queued = !hasUrl && block.startedAt == null && !regenRunning
  const failed = !hasUrl && (block.failed === true || message.error != null)
  const cancelled = !hasUrl && !failed && message.status === 'stopped'

  const suggestions = useMemo(
    () => (hasUrl ? imageEditSuggestions(block.image.prompt) : []),
    [hasUrl, block.image.prompt]
  )

  const applySuggestion = (id: string, instruction: string) => {
    if (activeSuggestion) {
      return
    }
    setActiveSuggestion(id)
    setViewerOpen(false)
    void regenerateImage(sessionId, message.id, step.key, instruction).finally(() => {
      setActiveSuggestion(null)
    })
  }

  if (hasUrl) {
    const regenerating = activeSuggestion !== null || regenRunning
    return (
      <figure className={styles.imageCard}>
        <button
          type="button"
          className={styles.imageRevealButton}
          aria-label={t('imageViewerOpen')}
          onClick={() => setViewerOpen(true)}
        >
          <img
            className={styles.image}
            src={block.image.url}
            alt={block.image.prompt || 'AI generated image'}
            loading="lazy"
          />
          <span className={styles.imageHoverHint} aria-hidden>
            <Maximize2 size={15} strokeWidth={1.8} />
          </span>
        </button>
        {/* v1.47.0：应用建议中的柔和进度条（不喧哗，motion-off 全停） */}
        {regenerating ? (
          <span className={styles.imageEditPending} aria-live="polite">
            <span className={styles.imageEditPendingBar} />
          </span>
        ) : null}
        {viewerOpen ? (
          <ImageViewer
            url={block.image.url}
            prompt={block.image.prompt}
            suggestions={suggestions}
            onApplySuggestion={(instruction) => {
              const target = suggestions.find((item) => item.instruction === instruction)
              applySuggestion(target?.id ?? 'custom', instruction)
            }}
            onClose={() => setViewerOpen(false)}
          />
        ) : null}
      </figure>
    )
  }

  if (failed || cancelled) {
    return (
      <figure className={clsx(styles.imageCard, styles.imageIssueCard)} aria-live="polite">
        <span className={styles.imageIssueIcon} aria-hidden>
          {failed ? <ImageOff size={15} strokeWidth={1.8} /> : <Ban size={15} strokeWidth={1.8} />}
        </span>
        <span className={styles.imageIssueText}>
          {failed ? t('imageFailed') : t('imageCancelled')}
        </span>
        <button
          type="button"
          className={styles.imageRetryAction}
          disabled={regenRunning}
          onClick={() => void regenerateImage(sessionId, message.id, step.key)}
        >
          <RefreshCw size={13} strokeWidth={1.8} aria-hidden />
          {t('imageRetryAction')}
        </button>
      </figure>
    )
  }

  return (
    <figure className={styles.imageCard} aria-live="polite">
      <div className={styles.imageCanvas}>
        {/* 慢漂移彩色光晕（Blur 底）—— 两团品牌色柔光，无玻璃盒、无文字框 */}
        <span className={clsx(styles.imageGlow, styles.imageGlowA)} aria-hidden />
        <span className={clsx(styles.imageGlow, styles.imageGlowB)} aria-hidden />
        {/* 对角 Shimmer 扫光 */}
        <span className={styles.imageShimmer} aria-hidden />
        <span className={styles.imagePendingBody}>
          <span className={styles.imagePendingTitle}>
            {queued ? t('imageQueued') : t('imageCreating')}
          </span>
          <span className={styles.imagePendingHint}>
            {queued ? t('imageQueuedHint') : t('imageCreatingHint')}
          </span>
          {/* 三粒错峰呼吸点（优雅、不喧哗；motion-off 全停） */}
          <span className={styles.imageDots} aria-hidden>
            {[0, 1, 2].map((index) => (
              <span
                key={index}
                className={styles.imageDot}
                style={{ animationDelay: `${index * 0.22}s` }}
              />
            ))}
          </span>
        </span>
      </div>
    </figure>
  )
}
