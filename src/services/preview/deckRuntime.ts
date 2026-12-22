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
  const revealMatch = code.match(/<div[^>]*class\s*=\s*["'][^"']*(?:^|\s)slides(?=[\s"'])[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)
  if (revealMatch) {
    const sections = revealMatch[1].match(/<section[\s>]/gi)
    if ((sections?.length ?? 0) >= 2) {
      return true
    }
  }
  let swiperCount = 0
  for (const match of code.matchAll(/<(?:section|div)\b[^>]*\bclass\s*=\s*(["'])([^"']*)\1/gi)) {
    const tokens = (match[2] ?? '').split(/\s+/)
    if (tokens.includes('swiper-slide')) {
      swiperCount += 1
    }
  }
  return swiperCount >= 2
}

const EXTERNAL_DECK_LIB = /<script[^>]+src\s*=\s*["'][^"']*(reveal|impress|swiper|shower|slidev|deck\.js)[^"']*["']/i

const hasExternalDeckLib = (code: string): boolean => EXTERNAL_DECK_LIB.test(code)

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
  var slides = Array.prototype.slice.call(document.querySelectorAll('.slide'));
  if (!slides.length) {
    slides = Array.prototype.slice.call(document.querySelectorAll('.reveal .slides > section, .slides > section'));
  }
  if (!slides.length) {
    slides = Array.prototype.slice.call(document.querySelectorAll('.swiper-slide'));
  }
  if (!slides.length) return;
  document.documentElement.classList.add('gemo-deck-on');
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
