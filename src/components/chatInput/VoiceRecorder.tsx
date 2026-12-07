import { useEffect, useRef } from 'react'
import clsx from 'clsx'
import { ArrowUpIcon, X } from 'lucide-react'
import { useTranslate } from '../../i18n/index.js'
import type { VoiceInputStatus } from './useVoiceInput.js'
import styles from './VoiceRecorder.module.css'

/**
 * v1.48.0（用户命令 «غير تصميم recording voice … مثل تبع ChatGPT and Grok و
 * دعم عربي فيه كلام و تصميم و انميشين احترافيه حديثه مش اللي عندنا لحين»）:
 *
 * 录音接管层（Recording Takeover）—— ChatGPT / Grok 同款心智：
 * - 录音态：输入区整体让位给一块圆角面板 —— 左 × 取消 / 中央真实波形
 *   （recorder 的 AnalyserNode 实时 RMS 驱动 28 根柱，浏览器听写模式无分析
 *   节点时以平滑伪波诚实装饰）/ 右品牌色圆形确认（→ 停止并转写插入）；
 * - 转写态：波形收拢为进程环 + 「Transcribing…」，× 仍可取消；
 * - v1.49.0（用户命令 «زيله تبع أختار لغه — Auto خليه من نضام يتعرف»）：
 *   语言徽章行整行移除 —— 语言恒由系统自动识别，面板只剩计时与波形；
 *   新增浏览器听写的实时中间文本行（打字机式淡入，识别到什么立刻看见）；
 * - v1.49.0（用户命令 «ليش وحده يتسكر؟ خلي المستخدم هو اللي يسكره»）：
 *   持续收音 + 断线自动重启 —— 面板只响应用户的 × / ✓，绝不自关；
 * - 动效：入场 200ms 淡入升起，柱条 90ms 高度过渡，发送钮录音中 2.4s 呼吸
 *   光晕；全部尊重 prefers-reduced-motion / body.motion-off。
 */

const BAR_COUNT = 36
/** 无分析节点（浏览器听写）时的装饰波 —— 平滑噪声，不假装是真实电平 */
const idleBar = (index: number, tick: number): number => {
  const a = Math.sin(tick * 0.011 + index * 0.55) * 0.5 + 0.5
  const b = Math.sin(tick * 0.023 + index * 1.3) * 0.5 + 0.5
  return 10 + (a * 0.6 + b * 0.4) * 34
}

const formatTime = (seconds: number): string => {
  const m = Math.floor(seconds / 60)
  const s = seconds % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

export const VoiceRecorder = ({
  status,
  seconds,
  interim,
  getAnalyser,
  onCancel,
  onConfirm,
}: {
  /** 完整状态机：idle 由调用方条件渲染挡住，这里再守一道（防御式） */
  status: VoiceInputStatus
  seconds: number
  /** v1.49.0：浏览器听写实时中间文本（WAV 模式恒为空 —— 转写在服务端） */
  interim?: string
  getAnalyser: () => AnalyserNode | null
  onCancel: () => void
  onConfirm: () => void
}) => {
  const t = useTranslate()
  const barsRef = useRef<HTMLDivElement | null>(null)
  const recording = status === 'recording'
  const liveText = recording ? (interim ?? '').trim() : ''

  // 波形驱动：录音态每帧读取 AnalyserNode 真实电平（无节点时走平滑装饰波）。
  // rAF 循环直接写 DOM 高度 —— 一帧一次、零 React 重渲。
  useEffect(() => {
    if (!recording) {
      return
    }
    let frame = 0
    const heights = Array.from({ length: BAR_COUNT }, () => 10)
    const tick = () => {
      const container = barsRef.current
      if (container) {
        const analyser = getAnalyser()
        let level = 0
        if (analyser) {
          const data = new Uint8Array(analyser.fftSize)
          analyser.getByteTimeDomainData(data)
          let sum = 0
          for (let i = 0; i < data.length; i += 1) {
            const v = (data[i] - 128) / 128
            sum += v * v
          }
          level = Math.sqrt(sum / data.length) // RMS 0..1
        }
        const now = performance.now()
        for (let i = 0; i < BAR_COUNT; i += 1) {
          const target = analyser
            ? 10 + Math.min(1, level * 3.4) * (0.45 + 0.55 * Math.abs(Math.sin(now * 0.006 + i * 0.9))) * 44
            : idleBar(i, now)
          heights[i] += (target - heights[i]) * 0.35
          const bar = container.children[i] as HTMLElement | undefined
          if (bar) {
            bar.style.height = `${Math.max(4, Math.round(heights[i]))}px`
          }
        }
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [recording, getAnalyser])

  // 防御守门（hooks 之后）：正常调用永不发生 —— ChatInput 只在非 idle 挂载
  if (status === 'idle') {
    return null
  }

  return (
    <div
      className={clsx(styles.panel, status === 'transcribing' && styles.transcribing)}
      role="status"
      aria-label={recording ? t('voiceInputStop') : t('voiceRecorderTranscribing')}
    >
      <div className={styles.topRow}>
        {recording ? (
          <span className={styles.timer}>
            <span className={styles.timerDot} aria-hidden />
            {formatTime(seconds)}
          </span>
        ) : (
          <span className={styles.timer}>
            <span className={clsx(styles.timerDot, styles.timerDotSpinWrap)} aria-hidden>
              <span className={styles.spin} />
            </span>
            {t('voiceRecorderTranscribing')}
          </span>
        )}
        {/* v1.48.2：语言恒由系统自动检测 —— 顶部行只剩计时/转写状态 */}
      </div>
      <div className={styles.mainRow}>
        <button
          type="button"
          className={styles.cancelBtn}
          aria-label={t('voiceInputCancel')}
          title={t('voiceInputCancel')}
          onClick={onCancel}
        >
          <X size={17} strokeWidth={2.2} aria-hidden />
        </button>
        <div className={styles.wave} aria-hidden>
          <div className={styles.bars} ref={barsRef}>
            {Array.from({ length: BAR_COUNT }, (_, index) => (
              <span key={index} className={styles.bar} style={{ height: 10 }} />
            ))}
          </div>
        </div>
        <button
          type="button"
          className={clsx(styles.confirmBtn, recording && styles.confirmRecording)}
          aria-label={t('voiceInputStop')}
          title={t('voiceInputStop')}
          disabled={!recording}
          onClick={onConfirm}
        >
          {recording ? (
            <ArrowUpIcon size={18} strokeWidth={2.4} aria-hidden />
          ) : (
            <span className={styles.spin} aria-hidden />
          )}
        </button>
      </div>
      {/* v1.48.2：DeepSeek 同款双提示行 —— 波形下方一排小字，两侧各对着一枚按钮 */}
      <div className={styles.hintsRow} aria-hidden>
        <span className={styles.hint}>
          <X size={11} strokeWidth={2.4} />
          {t('voiceRecorderCancelHint')}
        </span>
        <span className={clsx(styles.hint, styles.hintEnd)}>
          <ArrowUpIcon size={11} strokeWidth={2.4} />
          {t('voiceRecorderSendHint')}
        </span>
      </div>
      {/* v1.49.0：实时中间文本 —— 浏览器听写识别到什么立刻显示（自动语言检测），
          占位高度固定避免面板跳动；WAV 服务端转写模式恒为空不渲染。 */}
      {liveText ? (
        <div className={styles.liveText} aria-live="polite">
          {liveText}
        </div>
      ) : null}
    </div>
  )
}
