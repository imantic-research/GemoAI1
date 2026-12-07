/**
 * v1.46.0 · Deck Runtime（用户命令 «جيب مكتبات تصميم دعم عمل Create a slide deck
 * او pdf … في preview، مسار عمل موحد» — 根修统一路径）：
 *
 * 模型按 GEMO_RENDER_CAPABILITY 契约产出单文件 HTML 幻灯片（每个 slide 是
 * <section class="slide">）。本运行时**注入**到既有预览路径（Artifacts canvas
 * 的 srcdoc 组装 —— 不新增任何面板/系统）：幻灯片自动获得
 *   - 方向键 / 点击翻页 / 触屏滑动（RTL 感知）；
 *   - 底部圆点导航 + 右下页码（3 / 12）；
 *   - 全屏按钮 + 打印导出 PDF（@media print：一页一张，1280×720 缩放）；
 *   - 深浅主题自动适配（prefers-color-scheme）。
 *
 * v1.48.0（用户命令 «ادعم مكتبات تبع slides»）—— 幻灯片库支持（同一运行时、
 * 零新系统）：
 *   - 原生 .slide 分节（默认，离线必成）；
 *   - reveal.js 结构（.reveal > .slides > section / .slides > section）；
 *   - swiper 结构（.swiper-slide）—— 三种标记同享导航/全屏/打印（适配层在
 *     运行时内部归一化，不改动文档 DOM 结构）；
 *   - 显式链接 CDN 幻灯片库（reveal.js / impress.js / swiper …）的 deck：
 *     运行时只注入打印分页 CSS，导航交给库本身 —— 绝不与库打架。
 *
 * 设计铁律：模型自己的样式优先 —— 注入的样式只做布局基座（.slide 可见性/
 * 打印分页），绝不覆盖用户配色；无 slide 迹象的 HTML 一字节不动。
 */

/** HTML 是否是幻灯片（≥2 张幻灯片才值得启用运行时；1 张就是普通页面）。
 *  v1.48.0：reveal.js / swiper 结构同样识别（库适配的门槛）。
 *  v1.49.0（P5 — 误伤白页根修）：类名匹配从「包含 slide 子串」收紧为「精确
 *  class token」—— 旧正则把 slideshow / slide-in / slides-wrapper 等动画类
 *  全部当成幻灯片 → 注入 .slide{display:none} 把普通页面整页藏成黑/白屏。 */
const DECK_SLIDE_TOKENS = new Set(['slide', 'swiper-slide'])

export const hasSlides = (code: string): boolean => {
  let nativeCount = 0
  for (const match of code.matchAll(/<(?:section|div)\b[^>]*\bclass\s*=\s*(["'])([^"']*)\1/gi)) {
    const tokens = (match[2] ?? '').split(/\s+/)
    if (tokens.some((token) => DECK_SLIDE_TOKENS.has(token))) {
      nativeCount += 1
    }
  }
  if (nativeCount >= 2) {
    return true
  }
  // reveal.js 结构：.slides 容器内 ≥2 个裸 section（.slides 本身是容器 token，
  // 精确匹配 —— slideshow / slide-in 不再误命中）
  const revealMatch = code.match(/<div[^>]*class\s*=\s*["'][^"']*(?:^|\s)slides(?=[\s"'])[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)
  if (revealMatch) {
    const sections = revealMatch[1].match(/<section[\s>]/gi)
    if ((sections?.length ?? 0) >= 2) {
      return true
    }
  }
  // swiper 结构
  let swiperCount = 0
  for (const match of code.matchAll(/<(?:section|div)\b[^>]*\bclass\s*=\s*(["'])([^"']*)\1/gi)) {
    const tokens = (match[2] ?? '').split(/\s+/)
    if (tokens.includes('swiper-slide')) {
      swiperCount += 1
    }
  }
  return swiperCount >= 2
}

/**
 * v1.48.0：deck 是否显式挂载了外部幻灯片库（CDN script）——
 * 命中时运行时让位：只注入打印分页 CSS，导航归库管。
 */
const EXTERNAL_DECK_LIB = /<script[^>]+src\s*=\s*["'][^"']*(reveal|impress|swiper|shower|slidev|deck\.js)[^"']*["']/i

const hasExternalDeckLib = (code: string): boolean => EXTERNAL_DECK_LIB.test(code)

/** 打印分页 CSS（库 deck 也注入 —— Print-to-PDF 与运行时无关，恒可用） */
const DECK_PRINT_CSS = `
/* Gemo Deck Runtime print base (injected) */
@media print {
  @page { size: 1280px 720px; margin: 0; }
  .gemo-deck-chrome { display: none !important; }
  .gemo-deck-stage { width: auto !important; height: auto !important; overflow: visible !important; }
  .slide { display: block !important; break-after: page; page-break-after: always; width: 1280px; height: 720px; }
  .reveal .slides section, .slides > section, .swiper-slide { display: block !important; position: static !important; break-after: page; page-break-after: always; width: 1280px !important; height: 720px !important; }
  body { background: #fff !important; }
}
`

const DECK_BASE_CSS = `
/* Gemo Deck Runtime base (injected)
   v1.49.0（P5）：藏页 CSS 全部挂在 html.gemo-deck-on 之下 —— 该标志由注入
   脚本在确认本页真的是 deck 后立即添加。脚本崩溃/被拦/结构不符 → 无标志 →
   所有内容照常可见（旧版 .slide{display:none} 无条件下会把误伤页整页藏黑）。 */
html, body { margin: 0; }
html.gemo-deck-on body { background: #0b0d12; }
.gemo-deck-stage { position: relative; width: 100vw; height: 100vh; overflow: hidden; }
html.gemo-deck-on .slide { display: none; }
html.gemo-deck-on .slide.gemo-deck-active { display: block; }
/* 非运行时降级：打印时全部可见 */
@media print {
  .gemo-deck-chrome { display: none !important; }
  .gemo-deck-stage { width: auto; height: auto; overflow: visible; }
  .slide { display: block !important; break-after: page; page-break-after: always; width: 1280px; height: 720px; }
  body { background: #fff; }
}
@media print {
  @page { size: 1280px 720px; margin: 0; }
}
.gemo-deck-chrome { position: fixed; inset-inline: 0; bottom: 0; display: flex; align-items: center; justify-content: center; gap: 6px; padding: 10px; z-index: 2147483000; font-family: system-ui, sans-serif; user-select: none; }
.gemo-deck-chrome button { appearance: none; border: 1px solid rgba(255,255,255,0.16); background: rgba(18,20,28,0.72); color: #eef1f8; width: 30px; height: 30px; border-radius: 8px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; font-size: 14px; backdrop-filter: blur(6px); }
.gemo-deck-chrome button:hover { background: rgba(40,44,58,0.86); }
.gemo-deck-dots { display: inline-flex; gap: 5px; align-items: center; padding: 0 8px; }
.gemo-deck-dots i { width: 6px; height: 6px; border-radius: 999px; background: rgba(255,255,255,0.28); transition: background 140ms ease, transform 140ms ease; }
.gemo-deck-dots i.gemo-deck-on { background: #3964fe; transform: scale(1.25); }
.gemo-deck-count { color: rgba(255,255,255,0.72); font-size: 12px; min-width: 44px; text-align: center; font-variant-numeric: tabular-nums; }
`

const DECK_SCRIPT = `
(function () {
  // v1.48.0 库适配层：原生 .slide → reveal.js 结构 → swiper 结构，同一路径归一化
  var slides = Array.prototype.slice.call(document.querySelectorAll('.slide'));
  if (!slides.length) {
    slides = Array.prototype.slice.call(document.querySelectorAll('.reveal .slides > section, .slides > section'));
  }
  if (!slides.length) {
    slides = Array.prototype.slice.call(document.querySelectorAll('.swiper-slide'));
  }
  if (!slides.length) return;
  // v1.49.0（P5）：确认是 deck → 立即点亮 html 级标志（藏页 CSS 生效前提）。
  // 此后任何脚本异常都不会把页面留在「藏起一切」的状态（CSS 门随标志走）。
  document.documentElement.classList.add('gemo-deck-on');
  // 适配段的分节没有 .slide 类 —— 统一补上（布局基座 + 打印分页同一真源）
  slides.forEach(function (s) { if (!s.classList.contains('slide')) s.classList.add('slide'); });
  var stage = document.createElement('div');
  stage.className = 'gemo-deck-stage';
  var parent = slides[0].parentNode;
  parent.insertBefore(stage, slides[0]);
  slides.forEach(function (s) { stage.appendChild(s); });
  var chrome = document.createElement('div');
  chrome.className = 'gemo-deck-chrome';
  var prev = document.createElement('button'); prev.type = 'button'; prev.setAttribute('aria-label', 'Previous slide'); prev.textContent = '‹';
  var dots = document.createElement('span'); dots.className = 'gemo-deck-dots';
  var next = document.createElement('button'); next.type = 'button'; next.setAttribute('aria-label', 'Next slide'); next.textContent = '›';
  var count = document.createElement('span'); count.className = 'gemo-deck-count';
  var full = document.createElement('button'); full.type = 'button'; full.setAttribute('aria-label', 'Fullscreen'); full.textContent = '⤢';
  var print = document.createElement('button'); print.type = 'button'; print.setAttribute('aria-label', 'Export PDF'); print.title = 'Export PDF'; print.textContent = '⎙';
  chrome.appendChild(prev); chrome.appendChild(dots); chrome.appendChild(next); chrome.appendChild(count); chrome.appendChild(full); chrome.appendChild(print);
  document.body.appendChild(chrome);
  slides.forEach(function (_, i) { var d = document.createElement('i'); if (!i) d.className = 'gemo-deck-on'; d.addEventListener('click', function () { go(i); }); dots.appendChild(d); });
  var index = 0;
  var rtl = getComputedStyle(document.documentElement).direction === 'rtl';
  function go(i) {
    index = Math.max(0, Math.min(slides.length - 1, i));
    slides.forEach(function (s, k) { s.classList.toggle('gemo-deck-active', k === index); });
    Array.prototype.forEach.call(dots.children, function (d, k) { d.classList.toggle('gemo-deck-on', k === index); });
    count.textContent = (index + 1) + ' / ' + slides.length;
  }
  // dir=1 → التالية (forward)، dir=-1 → السابقة — RTL يُحل في مواضع الاستدعاء فقط
  // (المرّتان السابقتان كانتا تطبيقًا مزدوجًا للانعكاس فأعطلا الأسهم في RTL).
  function step(dir) {
    go(index + dir);
  }
  prev.addEventListener('click', function () { step(rtl ? 1 : -1); });
  next.addEventListener('click', function () { step(rtl ? -1 : 1); });
  full.addEventListener('click', function () {
    if (document.fullscreenElement) { document.exitFullscreen(); } else { document.documentElement.requestFullscreen().catch(function () {}); }
  });
  print.addEventListener('click', function () { window.print(); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowRight') step(rtl ? -1 : 1);
    else if (e.key === 'ArrowLeft') step(rtl ? 1 : -1);
    else if (e.key === 'PageDown' || e.key === ' ') { e.preventDefault(); step(1); }
    else if (e.key === 'PageUp') { e.preventDefault(); step(-1); }
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(slides.length - 1);
  });
  var startX = null;
  document.addEventListener('touchstart', function (e) { startX = e.touches[0].clientX; }, { passive: true });
  document.addEventListener('touchend', function (e) {
    if (startX === null) return;
    var dx = e.changedTouches[0].clientX - startX;
    if (Math.abs(dx) > 48) step(dx < 0 ? (rtl ? -1 : 1) : (rtl ? 1 : -1));
    startX = null;
  }, { passive: true });
  go(0);
})();
`

/** 给含幻灯片的 HTML 注入 Gemo Deck Runtime；其它 HTML 原样返回。
 *  v1.48.0：显式挂了 CDN 幻灯片库的 deck —— 只注入打印 CSS，导航归库。 */
export const injectDeckRuntime = (code: string): string => {
  if (!hasSlides(code)) {
    return code
  }
  if (hasExternalDeckLib(code)) {
    const printCss = `<style data-gemo-deck>${DECK_PRINT_CSS}</style>`
    if (/<\/body>/i.test(code)) {
      return code.replace(/<\/body>/i, `${printCss}</body>`)
    }
    return `${code}${printCss}`
  }
  const css = `<style data-gemo-deck>${DECK_BASE_CSS}</style>`
  const script = `<script data-gemo-deck>${DECK_SCRIPT}</script>`
  if (/<\/body>/i.test(code)) {
    return code.replace(/<\/body>/i, `${css}${script}</body>`)
  }
  return `${code}${css}${script}`
}
