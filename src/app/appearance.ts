import {
  useSettings,
  type CodeFontChoice,
  type FontFamilyChoice,
  type MotionSpeed,
} from '../services/settings.js'
/**
 * 外观引擎（v9.5.1：Theme Builder 已彻底移除，应用只读主题体系 theme.css）：
 * 负责 Motion Studio（动效总开关）与 Typography Studio（界面 / 会话 / 代码三路字体 +
 * 字号 / 行高）写入 CSS 变量。订阅设置变化，首屏渲染前应用一次。
 * v1.40.0：壁纸工作室整体移除 —— 应用恒用 theme.css 默认背景。
 * 主题色一律来自 theme.css 的默认变量 —— 不再有行内 accent 覆盖层。
 * v1.5.0（用户命令「زر عادي يا شغل يا طفي」）：Motion 从五档降为二元总开关，
 * 本文件仍是唯一挂载点（body.motion-off），JS 动画门统一走 isMotionOff()。
 */

/** 中文字体回退：内置西文字体不含汉字，中英文混排时交还给系统中文字体 */
const CN_SANS = "'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif"

const FONT_STACKS: Record<FontFamilyChoice, string> = {
  system:
    "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, Cantarell, 'Open Sans', 'Helvetica Neue', sans-serif",
  sans: "'Segoe UI', 'Helvetica Neue', Helvetica, Arial, 'PingFang SC', 'Microsoft YaHei', sans-serif",
  serif: "Georgia, 'Times New Roman', 'Noto Serif SC', 'Source Han Serif SC', serif",
  mono: "'Cascadia Mono', Menlo, Consolas, 'Ubuntu Mono', 'Courier New', monospace",
  geist: `'Geist', system-ui, -apple-system, 'Segoe UI', ${CN_SANS}`,
  inter: `'Inter', system-ui, -apple-system, 'Segoe UI', ${CN_SANS}`,
  'space-grotesk': `'Space Grotesk', system-ui, -apple-system, 'Segoe UI', ${CN_SANS}`,
  satoshi: `'Satoshi', system-ui, -apple-system, 'Segoe UI', ${CN_SANS}`,
  manrope: `'Manrope', system-ui, -apple-system, 'Segoe UI', ${CN_SANS}`,
  'dm-sans': `'DM Sans', system-ui, -apple-system, 'Segoe UI', ${CN_SANS}`,
  newsreader: `'Newsreader', Georgia, 'Times New Roman', 'Noto Serif SC', serif`,
}

const CODE_STACKS: Record<CodeFontChoice, string> = {
  // 与 theme.css 的 --ds-font-family-code 默认栈一致
  mono: "Menlo, Monaco, Consolas, 'Cascadia Mono', 'Ubuntu Mono', 'DejaVu Sans Mono', 'Liberation Mono', 'JetBrains Mono', 'Fira Code', Cousine, 'Roboto Mono', 'Courier New', Courier, sans-serif, system-ui",
  'jetbrains-mono':
    "'JetBrains Mono', 'Cascadia Mono', Menlo, Consolas, 'Ubuntu Mono', 'DejaVu Sans Mono', 'Liberation Mono', monospace",
  'geist-mono':
    "'Geist Mono', 'JetBrains Mono', 'Cascadia Mono', Menlo, Consolas, 'Ubuntu Mono', monospace",
}

/**
 * JS 侧动效门（v1.5.0 二元化）：开关 OFF → true，运行时动画
 * （useSmoothStream 逐字释出 / ReadingBars 波形 / AnswerOutline 平滑滚动）据此
 * 立即静止。需要随开关实时翻转的组件直接订阅 useSettings 的 motion 字段；
 * 本函数供事件回调等非响应式位置取当前值。系统 Reduce Motion 不参与判定。
 */
export const isMotionOff = (): boolean => useSettings.getState().motion === 'off'

/** Motion Studio：覆盖全局过渡时长；v1.0.7 增设 Full 档与 motion-reduced 类门控
 *  v1.5.0 二元化（用户命令「زر عادي يا شغل يا طفي」）：单一总开关 ——
 *  on = 全站所有动画全开（等价旧 Full 档：无视系统 Reduce Motion，全设备全开，
 *  用户 v1.0.7 拍板延续）；off = body.motion-off 一个类即刻停掉一切动画
 *  （motion.css 的全站通配兜底 + 各加载器的静止可见回退都挂在它上）。
 *  系统 Reduce Motion 不再参与判定 —— 这个开关就是唯一真源，所见即所得。 */
const applyMotion = (motion: MotionSpeed) => {
  const body = document.body
  body.classList.toggle('motion-off', motion === 'off')
  // v1.5.0：motion-reduced / motion-full 不再挂载（五档体系退役）。
  // 历史样式文件里的 body.motion-reduced 选择器成为惰性空规则 —— 保留不动
  // （删 30+ 个文件里的 152 处引用风险远大于收益），appearance.ts 是唯一挂载点。
  body.classList.remove('motion-reduced', 'motion-full')
  body.style.removeProperty('--ds-transition-duration')
  body.style.removeProperty('--ds-transition-duration-slow')
}

/** v1.48.1 Interface Density：消息间距档位 —— body.density-compact 由各消息
 *  样式表的 var(--gemo-msg-gap) 消费；comfortable 是默认（不挂类）。 */
const applyDensity = (density: 'comfortable' | 'compact') => {
  document.body.classList.toggle('density-compact', density === 'compact')
  document.body.style.setProperty('--gemo-msg-gap', density === 'compact' ? '8px' : '16px')
}

/** v1.48.1 Background：应用画布背景风格 —— body[data-bg] 由 theme.css 消费
 *  （frame 画布的 background-image 叠层）；solid 是默认（移除属性）。 */
const applyBackgroundStyle = (backgroundStyle: 'solid' | 'gradient' | 'glow') => {
  const body = document.body
  if (backgroundStyle === 'solid') {
    body.removeAttribute('data-bg')
  } else {
    body.setAttribute('data-bg', backgroundStyle)
  }
}

/** v1.48.1 Accent Color：应用主色 —— body[data-accent] 由 theme.css 的覆盖层
 *  消费（品牌变量整组替换）；blue 是默认（移除属性，回到原生蓝）。 */
const applyAccent = (accent: 'blue' | 'purple' | 'green' | 'red') => {
  const body = document.body
  if (accent === 'blue') {
    body.removeAttribute('data-accent')
  } else {
    body.setAttribute('data-accent', accent)
  }
}

/** Typography Studio：界面 / 会话 / 代码三路字体与 Markdown 字号体系（按基准字号等比缩放） */
const applyTypography = (
  fontFamily: FontFamilyChoice,
  chatFontFamily: FontFamilyChoice | undefined,
  codeFontFamily: CodeFontChoice,
  fontSize: number,
  lineHeight: number
) => {
  const body = document.body
  body.style.setProperty('--dsw-font-family', FONT_STACKS[fontFamily])
  // 会话字体未单独选择时跟随界面字体
  body.style.setProperty('--dsw-font-chat-family', FONT_STACKS[chatFontFamily ?? fontFamily])
  body.style.setProperty('--ds-font-family-code', CODE_STACKS[codeFontFamily])
  const scale = fontSize / 16
  const lh = Math.round(fontSize * lineHeight)
  const font = (size: number, height: number, weight = 400) =>
    `${weight} ${Math.round(size * scale)}px/${Math.round(height * scale)}px var(--dsw-font-chat-family)`
  body.style.setProperty(
    '--dsw-font-markdown-base',
    `400 ${fontSize}px/${lh}px var(--dsw-font-chat-family)`
  )
  body.style.setProperty(
    '--dsw-font-markdown-base-strong',
    `600 ${fontSize}px/${lh}px var(--dsw-font-chat-family)`
  )
  body.style.setProperty('--dsw-font-markdown-h1', font(24, 34, 700))
  body.style.setProperty('--dsw-font-markdown-h2', font(22, 32, 700))
  body.style.setProperty('--dsw-font-markdown-h3', font(20, 30, 700))
  body.style.setProperty('--dsw-font-markdown-h4', font(16, 28, 600))
  body.style.setProperty('--dsw-font-markdown-table', font(15, 25))
  body.style.setProperty('--dsw-font-markdown-table-head', font(15, 25, 500))
  body.style.setProperty('--dsw-font-markdown-small', font(14, 24))
  body.style.setProperty('--dsw-font-markdown-small-strong', font(14, 24, 600))
}

const applyAppearance = () => {
  const {
    motion,
    fontFamily,
    chatFontFamily,
    codeFontFamily,
    fontSize,
    lineHeight,
    density,
    backgroundStyle,
    accent,
  } = useSettings.getState()
  applyMotion(motion)
  applyTypography(fontFamily, chatFontFamily, codeFontFamily, fontSize, lineHeight)
  applyDensity(density)
  applyBackgroundStyle(backgroundStyle)
  applyAccent(accent)
}

/** 首屏渲染前应用一次；随设置变化同步（主题切换由 theme.css 变量层自动接管，无需重算）。 */
export const setupAppearance = () => {
  applyAppearance()
  useSettings.subscribe(applyAppearance)
}
