import { useEffect, useRef, useState } from 'react'
import { useSettings } from '../../services/settings.js'

/**
 * 平滑流式显示（word-by-word fade 的数据层）：
 * 目标文本到达后不再一次性贴出，而是以 ~30fps 逐字释出 ——
 * 配合 Markdown 已有的 ds-block-in / 呼吸光标，新词以淡入方式浮现，消除「成段跳变」。
 * - 自适应速率：积压越多每帧释出越多（backlog/7，最少 3 字符），长代码块也能跟上；
 * - streaming 结束 / Motion 总开关关闭：立即对齐目标，零延迟收尾（v1.8.0：
 *   系统 Reduce Motion 不再参与判定，所有设备一律逐字释出）；
 * - 历史消息（active=false）直接返回原文，零开销。
 */
export const useSmoothStream = (text: string, active: boolean): { display: string; catching: boolean } => {
  const motionOff = useSettings((state) => state.motion === 'off')
  const enabled = active && !motionOff
  const [display, setDisplay] = useState(enabled ? '' : text)
  const stateRef = useRef({ shown: enabled ? 0 : text.length, raf: 0, last: 0, target: text })
  stateRef.current.target = text

  useEffect(() => {
    if (!enabled) {
      cancelAnimationFrame(stateRef.current.raf)
      stateRef.current.raf = 0
      if (display !== text) {
        setDisplay(text)
        stateRef.current.shown = text.length
      }
      return
    }
    const state = stateRef.current
    const step = (now: number) => {
      state.raf = 0
      const target = state.target
      if (state.shown > target.length) {
        state.shown = target.length
        setDisplay(target)
        return
      }
      if (state.shown < target.length) {
        // 30fps throttle; constant-ish reveal (Kimi/Claude feel): 3-10 chars/frame baseline.
        // v0.6.0 (Issue 6 root fix, fixed-window catch-up): the old two-tier formula
        // (3-10 chars/frame up to a 360-char backlog, then a jump to backlog/14) made a
        // sawtooth with burst providers: drain 300 chars/s < burst inflow -> silent pile-up
        // to 360 -> 3x fast-forward -> full stop until the next burst - exactly the reported
        // "writes, hangs, writes again". Single formula backlog/45 (~1.5s lag window): the
        // drain rate is continuous and tracks inflow at any backlog, bursts get spread
        // evenly, no freezes, and the end-of-turn residual lag shrinks to ~1.5s max.
        if (now - state.last >= 33) {
          state.last = now
          const backlog = target.length - state.shown
          const advance = Math.max(3, Math.ceil(backlog / 45))
          state.shown = Math.min(target.length, state.shown + advance)
          setDisplay(target.slice(0, state.shown))
        }
        state.raf = requestAnimationFrame(step)
      }
    }
    if (state.shown !== text.length && !state.raf) {
      state.raf = requestAnimationFrame(step)
    }
    return () => {
      cancelAnimationFrame(state.raf)
      state.raf = 0
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, enabled])

  return { display, catching: enabled && display.length < text.length }
}
