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
  // v1.5.0：动效门二元化 —— 订阅 Motion 总开关（设置里一关，逐字释出即刻对齐
  // 目标文本；不再读系统 Reduce Motion）。响应式订阅保证开关实时翻转。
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
        // 分支切换等场景目标变短：直接对齐
        state.shown = target.length
        setDisplay(target)
        return
      }
      if (state.shown < target.length) {
        // 30fps 节流；v9.7.3 匀速释出（Kimi/Claude 质感）：
        // 常规文本每帧 3–10 字（约 90–300 字符/秒）—— 不再随积压正比加速，
        // 服务端的整句/整行批次被均匀铺开，消除「成句跳变」；
        // v1.48.7（用户命令 «انميشين دقيق لي نماذج تبع فلاش و اخر»）：Gemo Free
        // 等快模型出字很快 —— 基线提至 3–10 字/帧，追平阈值 480→360（÷14），
        // 快模型流式跟手不拖沓，慢模型依然被均匀铺开、不跳变。
        if (now - state.last >= 33) {
          state.last = now
          const backlog = target.length - state.shown
          const advance =
            backlog > 360
              ? Math.max(11, Math.ceil(backlog / 14))
              : Math.min(10, Math.max(3, Math.ceil(backlog / 24)))
          state.shown = Math.min(target.length, state.shown + advance)
          setDisplay(target.slice(0, state.shown))
        }
        state.raf = requestAnimationFrame(step)
      }
    }
    // v1.1.0：目标变短也要调度（旧条件 shown < length 在缩短时永不排帧 ——
    // 对齐分支成了死代码，display 拖着旧的长文本不放）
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
