/**
 * Browser Probe（v1.19.0 · P4 — Real Browser Integration）:
 * تحقق متصفح حقيقي متصل بمساحة العمل ووقت تشغيل الوكيل — يفتح التطبيق الفعلي
 * (ملفات المشروع تجمع وتشغَّل في iframe حقيقي بنفس محرك المعاينة)، ثم:
 * 1. جاهزية تحميل حقيقية (ready/loaded)؛
 * 2. فحص DOM وحالة الصفحة (استعلام محددات)؛
 * 3. تفاعل حقيقي (click/type) بأوامر موجهة للجسر الداخلي؛
 * 4. التقاط أخطاء console (خطأ/تحذير)؛
 * 5. التقاط فشل الشبكة فعليًا (خطاف fetch/XHR داخل الصفحة)؛
 * 6. لقطات حقيقية (DOM → SVG → JPEG — نفس مسار webPreview، بلا صور مزيّفة)؛
 * 7. مقارنة المتوقع بالفعلي (expect: selector/contains/count) وتقرير نتيجة صادق.
 *
 * حدود صادقة: الصفحة داخل iframe مصدره opaque (sandbox) — الشبكة المقاسة هي
 * نداءات fetch/XHR التي تطلقها الصفحة نفسها؛ خوادم dev الخارجية تُفحص بجاهزية
 * منفذ حقيقية (process backend) قبل الفتح. لا ندّعي تحققًا لم يحدث.
 */

import {
  assembleProjectDocument,
  renderSvgToJpeg,
  type PreviewFile,
  type PreviewConsoleMessage,
} from '../preview/webPreview.js'

export type ProbeStep =
  | { action: 'click'; selector: string }
  | { action: 'type'; selector: string; text: string }
  | { action: 'wait'; ms: number }
  | { action: 'expect'; selector: string; contains?: string; minCount?: number; visible?: boolean }

export type NetworkFailure = {
  url: string
  status: number | null
  error: string
}

export type PageProbeResult = {
  entry: string
  loaded: boolean
  title: string
  interactions: { step: string; ok: boolean; note: string }[]
  consoleErrors: PreviewConsoleMessage[]
  consoleWarnings: PreviewConsoleMessage[]
  networkFailures: NetworkFailure[]
  domStats: { elements: number; textLength: number } | null
  screenshot: string | null
  screenshotNote: string | null
  expectations: { label: string; ok: boolean; detail: string }[]
  loadMs: number
}

export type BrowserVerificationResult = {
  ok: boolean
  pages: PageProbeResult[]
  report: string
  ranAt: number
}

/** جسر الفحص: console + أخطاء + شبكة + أوامر تفاعل + استعلام DOM + لقطة */
const PROBE_BRIDGE = `<script>
(function(){
  var RUN_ID = __GEMO_PROBE_RUN_ID__;
  var send = function(type, payload){
    try { parent.postMessage(Object.assign({ source: 'gemo-probe', type: type, runId: RUN_ID }, payload || {}), '*'); } catch (e) {}
  };
  var clip = function(text, max){ text = String(text); return text.length > max ? text.slice(0, max) + '…' : text; };
  // console capture
  ['log','info','warn','error'].forEach(function(level){
    var original = console[level] ? console[level].bind(console) : function(){};
    console[level] = function(){
      var parts = [];
      for (var i = 0; i < arguments.length; i += 1) {
        var a = arguments[i];
        try { parts.push(typeof a === 'object' ? JSON.stringify(a) : String(a)); } catch (e) { parts.push(String(a)); }
      }
      send('log', { level: level, text: clip(parts.join(' '), 500) });
      original.apply(null, arguments);
    };
  });
  window.addEventListener('error', function(event){
    send('log', { level: 'error', text: clip((event.message || 'Script error') + (event.filename ? ' @ ' + event.filename.split('/').pop() + ':' + event.lineno : ''), 500) });
  });
  window.addEventListener('unhandledrejection', function(event){
    var reason = event.reason;
    send('log', { level: 'error', text: clip('Unhandled promise rejection: ' + (reason && reason.message ? reason.message : String(reason)), 500) });
  });
  // P4: مراقبة الشبكة الحقيقية داخل الصفحة (fetch + XHR)
  if (typeof window.fetch === 'function') {
    var nativeFetch = window.fetch.bind(window);
    window.fetch = function(input, init){
      var url = typeof input === 'string' ? input : (input && input.url ? input.url : String(input));
      return nativeFetch(input, init).then(function(response){
        if (response && response.status >= 400) {
          send('net', { url: clip(url, 300), status: response.status, error: 'HTTP ' + response.status });
        }
        return response;
      }, function(err){
        send('net', { url: clip(url, 300), status: null, error: err && err.message ? err.message : String(err) });
        throw err;
      });
    };
  }
  if (typeof XMLHttpRequest === 'function') {
    var NativeXHR = XMLHttpRequest;
    var ProbedXHR = function(){
      var self = this;
      var xhr = new NativeXHR();
      var url = '';
      var open = xhr.open;
      xhr.open = function(method, u){ url = String(u); return open.apply(xhr, arguments); };
      xhr.addEventListener('error', function(){ send('net', { url: clip(url, 300), status: null, error: 'network error' }); });
      xhr.addEventListener('load', function(){
        if (xhr.status >= 400) { send('net', { url: clip(url, 300), status: xhr.status, error: 'HTTP ' + xhr.status }); }
      });
      self._xhr = xhr;
      self._url = function(){ return url; };
    };
    ProbedXHR.prototype = NativeXHR.prototype;
    try { window.XMLHttpRequest = ProbedXHR; } catch (e) { /* متصفح مقفل — نتابع بلا خطاف XHR */ }
  }
  // DOM query — بيانات حقيقية للتحقق
  function queryDom(selector){
    try {
      var nodes = document.querySelectorAll(selector);
      var first = nodes.length > 0 ? nodes[0] : null;
      var rect = first && first.getBoundingClientRect ? first.getBoundingClientRect() : null;
      var visible = false;
      if (first) {
        var style = window.getComputedStyle(first);
        visible = style && style.display !== 'none' && style.visibility !== 'hidden' && rect && (rect.width > 0 || rect.height > 0);
      }
      return {
        count: nodes.length,
        text: first ? clip((first.innerText || first.value || '').trim(), 400) : '',
        visible: !!visible,
        attrs: first && first.attributes ? Array.prototype.slice.call(first.attributes).slice(0, 12).map(function(a){ return a.name + '=' + clip(String(a.value), 60); }) : []
      };
    } catch (e) {
      return { count: 0, text: '', visible: false, attrs: [], error: String(e) };
    }
  }
  function domStats(){
    try {
      var body = document.body;
      if (!body) return null;
      return { elements: body.querySelectorAll('*').length, textLength: (body.innerText || '').trim().length };
    } catch (e) { return null; }
  }
  // تفاعل حقيقي: click/type (أحداث input/change موزعة كما المتصفح يفعل)
  function performClick(selector){
    try {
      var nodes = document.querySelectorAll(selector);
      if (nodes.length === 0) return { ok: false, note: 'no element matches ' + selector };
      nodes[0].scrollIntoView({ block: 'center' });
      var event = document.createEvent('MouseEvents');
      event.initEvent('click', true, true);
      nodes[0].dispatchEvent(event);
      return { ok: true, note: 'clicked 1/' + nodes.length };
    } catch (e) { return { ok: false, note: 'click failed: ' + String(e) }; }
  }
  function performType(selector, text){
    try {
      var nodes = document.querySelectorAll(selector);
      if (nodes.length === 0) return { ok: false, note: 'no element matches ' + selector };
      var el = nodes[0];
      el.focus && el.focus();
      el.value = text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { ok: true, note: 'typed ' + text.length + ' chars' };
    } catch (e) { return { ok: false, note: 'type failed: ' + String(e) }; }
  }
  function ready(){ send('ready', { stats: domStats(), title: clip(document.title || '', 120) }); }
  function loaded(){ send('loaded', {}); }
  if (document.readyState === 'complete') { setTimeout(function(){ ready(); loaded(); }, 40); }
  else {
    document.addEventListener('DOMContentLoaded', function(){ setTimeout(ready, 40); });
    window.addEventListener('load', function(){ loaded(); });
  }
  window.addEventListener('message', function(event){
    var data = event.data;
    if (!data || data.source !== 'gemo-probe-host' || data.runId !== RUN_ID) { return; }
    if (data.type === 'cmd') {
      var result;
      if (data.do === 'click') result = performClick(data.selector);
      else if (data.do === 'type') result = performType(data.selector, data.text);
      else if (data.do === 'query') result = queryDom(data.selector);
      else result = { ok: false, note: 'unknown command ' + data.do };
      send('cmd-result', { cmdId: data.cmdId, result: result });
    }
    if (data.type === 'snap') { snap(); }
  });
  function snap(){
    var settle = [document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve()];
    Promise.race([Promise.all(settle), new Promise(function(resolve){ setTimeout(resolve, 2000); })]).then(function(){
      requestAnimationFrame(function(){
        requestAnimationFrame(function(){
          try {
            var w = Math.max(document.documentElement.clientWidth, 900);
            var h = Math.max(document.documentElement.scrollHeight, 640);
            w = Math.min(w, 1280); h = Math.min(h, 1600);
            var clone = document.documentElement.cloneNode(true);
            clone.querySelectorAll('script').forEach(function(el){ el.remove(); });
            var xml = new XMLSerializer().serializeToString(clone);
            var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '">' +
              '<foreignObject width="100%" height="100%">' + xml + '</foreignObject></svg>';
            send('screenshot-svg', { svg: svg, width: w, height: h });
          } catch (e) {
            send('probe-error', { error: 'snap failed: ' + String(e) });
          }
        });
      });
    });
  }
})();
</script>`

type RunOnePageOptions = {
  entry?: string
  steps: readonly ProbeStep[]
  settleMs?: number
  timeoutMs?: number
  captureScreenshot?: boolean
  signal?: AbortSignal
}


/** تشغيل صفحة واحدة: تحميل حقيقي → خطوات تفاعل → توقعات → لقطة */
const runOnePage = async (files: PreviewFile[], options: RunOnePageOptions): Promise<PageProbeResult> => {
  const startedAt = Date.now()
  const runId = `probe_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
  const bridge = PROBE_BRIDGE.replace('__GEMO_PROBE_RUN_ID__', JSON.stringify(runId))
  // التجميع مع جسر الفحص: نعيد استعمال المجمّع نفسه ثم نحقن الجسر يدويًا
  const assembled = assembleProjectDocument(files, options.entry, '')
  if (!assembled) {
    return {
      entry: options.entry ?? '', loaded: false, title: '',
      interactions: [], consoleErrors: [], consoleWarnings: [], networkFailures: [],
      domStats: null, screenshot: null, screenshotNote: 'no html entry',
      expectations: [{ label: 'html entry exists', ok: false, detail: 'no .html entry in workspace files' }],
      loadMs: 0,
    }
  }
  const doc = assembled.doc.includes('<head>')
    ? assembled.doc.replace('<head>', `<head>\n${bridge}`)
    : assembled.doc

  const messages: PreviewConsoleMessage[] = []
  const networkFailures: NetworkFailure[] = []
  const interactions: { step: string; ok: boolean; note: string }[] = []
  const expectations: { label: string; ok: boolean; detail: string }[] = []
  let domStats: { elements: number; textLength: number } | null = null
  let title = ''
  let loaded = false
  let screenshot: string | null = null
  let screenshotNote: string | null = null
  let finished = false

  return new Promise<PageProbeResult>((resolve) => {
    let frame: HTMLIFrameElement | null = null
    let hardTimer = 0 as unknown as ReturnType<typeof setTimeout>
    const pendingCmds = new Map<number, (result: { ok?: boolean; note?: string; count?: number; text?: string; visible?: boolean; attrs?: string[] }) => void>()
    let cmdSeq = 0

    const finish = () => {
      if (finished) return
      finished = true
      clearTimeout(hardTimer)
      window.removeEventListener('message', onMessage)
      options.signal?.removeEventListener('abort', onAbort)
      if (frame) frame.remove()
      resolve({
        entry: assembled.entry,
        loaded,
        title,
        interactions,
        consoleErrors: messages.filter((m) => m.level === 'error'),
        consoleWarnings: messages.filter((m) => m.level === 'warn'),
        networkFailures,
        domStats,
        screenshot,
        screenshotNote,
        expectations,
        loadMs: Date.now() - startedAt,
      })
    }
    const onAbort = () => finish()

    const sendCmd = (doWhat: 'click' | 'type' | 'query', selector: string, text?: string) =>
      new Promise<{ ok?: boolean; note?: string; count?: number; text?: string; visible?: boolean; attrs?: string[] }>((resolveCmd) => {
        const cmdId = ++cmdSeq
        pendingCmds.set(cmdId, resolveCmd)
        try {
          frame?.contentWindow?.postMessage({ source: 'gemo-probe-host', runId, type: 'cmd', cmdId, do: doWhat, selector, text }, '*')
        } catch {
          pendingCmds.delete(cmdId)
          resolveCmd({ ok: false, note: 'frame unreachable' })
        }
        setTimeout(() => {
          if (pendingCmds.has(cmdId)) {
            pendingCmds.delete(cmdId)
            resolveCmd({ ok: false, note: 'command timed out' })
          }
        }, 3000)
      })

    const onMessage = (event: MessageEvent) => {
      const data = event.data as {
        source?: string; type?: string; runId?: string; level?: string; text?: string
        stats?: { elements?: number; textLength?: number }; title?: string
        url?: string; status?: number | null; error?: string
        cmdId?: number; result?: { ok?: boolean; note?: string; count?: number; text?: string; visible?: boolean }
        svg?: string; width?: number; height?: number
      } | null
      if (!data || data.source !== 'gemo-probe' || data.runId !== runId) return
      if (data.type === 'log' && typeof data.text === 'string') {
        messages.push({
          level: data.level === 'error' || data.level === 'warn' || data.level === 'info' ? data.level : 'log',
          text: data.text,
          at: Date.now(),
        })
      } else if (data.type === 'net' && typeof data.url === 'string') {
        networkFailures.push({ url: data.url, status: data.status ?? null, error: data.error ?? '' })
      } else if (data.type === 'ready') {
        loaded = true
        if (data.stats) domStats = { elements: data.stats.elements ?? 0, textLength: data.stats.textLength ?? 0 }
        if (typeof data.title === 'string') title = data.title
      } else if (data.type === 'cmd-result' && typeof data.cmdId === 'number') {
        const resolveCmd = pendingCmds.get(data.cmdId)
        if (resolveCmd) {
          pendingCmds.delete(data.cmdId)
          resolveCmd(data.result ?? { ok: false, note: 'empty result' })
        }
      } else if (data.type === 'screenshot-svg' && typeof data.svg === 'string') {
        void renderSvgToJpeg(data.svg, data.width ?? 900, data.height ?? 640).then((rendered) => {
          if (rendered.dataUrl) screenshot = rendered.dataUrl
          else screenshotNote = rendered.error ?? 'screenshot unavailable'
        })
      } else if (data.type === 'probe-error') {
        screenshotNote = data.error ?? 'probe error'
      }
    }

    window.addEventListener('message', onMessage)
    options.signal?.addEventListener('abort', onAbort, { once: true })
    hardTimer = setTimeout(finish, options.timeoutMs ?? 30_000)

    try {
      frame = document.createElement('iframe')
      frame.setAttribute('sandbox', 'allow-scripts allow-modals')
      frame.setAttribute('aria-hidden', 'true')
      frame.style.cssText = 'position:fixed;left:-99999px;top:0;width:900px;height:640px;border:0;visibility:hidden;pointer-events:none;'
      frame.srcdoc = doc
      document.body.appendChild(frame)
    } catch {
      finish()
      return
    }

    // تنفيذ الخطوات بعد الجاهزية (أو سقوط زمني)
    const runSteps = async () => {
      // انتظار الجاهزية حتى 6 ثوانٍ
      const waitUntil = Date.now() + 6000
      while (!loaded && Date.now() < waitUntil) {
        await new Promise((r) => setTimeout(r, 120))
      }
      for (const step of options.steps) {
        if (finished) return
        if (step.action === 'wait') {
          await new Promise((r) => setTimeout(r, Math.min(step.ms, 5000)))
        } else if (step.action === 'click') {
          const result = await sendCmd('click', step.selector)
          interactions.push({ step: `click ${step.selector}`, ok: result.ok === true, note: result.note ?? '' })
        } else if (step.action === 'type') {
          const result = await sendCmd('type', step.selector, step.text)
          interactions.push({ step: `type ${step.selector} (${step.text.length} chars)`, ok: result.ok === true, note: result.note ?? '' })
        } else if (step.action === 'expect') {
          const result = await sendCmd('query', step.selector)
          let ok = (result.count ?? 0) > 0
          let detail = `count=${result.count ?? 0}`
          if (ok && step.contains !== undefined) {
            ok = (result.text ?? '').includes(step.contains)
            detail += ` contains "${step.contains}"=${ok}`
          }
          if (ok && step.minCount !== undefined) {
            ok = (result.count ?? 0) >= step.minCount
            detail += ` minCount ${step.minCount}=${ok}`
          }
          if (ok && step.visible !== undefined) {
            ok = (result.visible ?? false) === step.visible
            detail += ` visible=${result.visible}`
          }
          expectations.push({ label: `expect ${step.selector}`, ok, detail })
        }
      }
      // لقطة بعد التفاعلات (حالة الصفحة الفعلية بعد الأفعال — لا قبلها)
      if (options.captureScreenshot !== false && loaded) {
        try {
          frame?.contentWindow?.postMessage({ source: 'gemo-probe-host', runId, type: 'snap' }, '*')
        } catch {
          screenshotNote = 'snapshot dispatch failed'
        }
      }
      // مهلة إضافية لللقطة ثم النهاية
      setTimeout(finish, 2200)
    }
    void runSteps()
  })
}

/**
 * التحقق الكامل (P4/P5): شغّل التطبيق الحقيقي (ملفات مساحة العمل)، طبّق خطوات
 * التفاعل، قيّم التوقعات، والتقط أخطاء console/الشبكة، ولقطات فعلية.
 * صفحات متعددة: يُشغَّل كل entry على حدة ويجمع التقرير (تنقل حقيقي بين الصفحات).
 */
export const verifyInBrowser = async (
  files: PreviewFile[],
  input: {
    entries?: string[]
    steps?: readonly ProbeStep[]
    settleMs?: number
    timeoutMs?: number
    captureScreenshot?: boolean
    signal?: AbortSignal
  } = {},
): Promise<BrowserVerificationResult> => {
  const steps = input.steps ?? []
  const entries =
    input.entries && input.entries.length > 0
      ? input.entries
      : files.filter((f) => /\.html?$/i.test(f.name)).slice(0, 5).map((f) => f.name)
  const pages: PageProbeResult[] = []
  for (const entry of entries.slice(0, 5)) {
    pages.push(
      await runOnePage(files, {
        entry,
        steps,
        settleMs: input.settleMs,
        timeoutMs: input.timeoutMs,
        captureScreenshot: input.captureScreenshot,
        signal: input.signal,
      }),
    )
  }
  const ok =
    pages.length > 0 &&
    pages.every((p) => p.loaded && p.consoleErrors.length === 0 && p.expectations.every((e) => e.ok) && p.interactions.every((i) => i.ok))
  return { ok, pages, report: buildReport(pages), ranAt: Date.now() }
}

/** تقرير نصي صادق — يجمع الحقائق لا المديح */
export const buildReport = (pages: readonly PageProbeResult[]): string => {
  const lines: string[] = ['BROWSER VERIFICATION REPORT (real iframe run of the actual project files)']
  for (const page of pages) {
    lines.push(`--- ${page.entry} ---`)
    lines.push(`loaded: ${page.loaded} (${page.loadMs}ms), title: "${page.title}"`)
    if (page.domStats) {
      lines.push(`DOM: ${page.domStats.elements} elements, text ${page.domStats.textLength} chars`)
    }
    for (const i of page.interactions) {
      lines.push(`interaction ${i.step}: ${i.ok ? 'OK' : 'FAILED'} ${i.note}`)
    }
    for (const e of page.expectations) {
      lines.push(`expectation ${e.label}: ${e.ok ? 'PASS' : 'FAIL'} (${e.detail})`)
    }
    if (page.consoleErrors.length > 0) {
      lines.push(`console errors (${page.consoleErrors.length}): ${page.consoleErrors.slice(0, 5).map((e) => e.text.slice(0, 120)).join(' | ')}`)
    } else {
      lines.push('console errors: none')
    }
    if (page.consoleWarnings.length > 0) {
      lines.push(`console warnings: ${page.consoleWarnings.length}`)
    }
    if (page.networkFailures.length > 0) {
      lines.push(`network failures (${page.networkFailures.length}): ${page.networkFailures.slice(0, 5).map((f) => `${f.url} ${f.error}`).join(' | ')}`)
    }
    lines.push(`screenshot: ${page.screenshot ? 'captured (real)' : `unavailable — ${page.screenshotNote ?? 'not captured'}`}`)
  }
  const allOk = pages.every((p) => p.loaded && p.consoleErrors.length === 0 && p.expectations.every((e) => e.ok) && p.interactions.every((i) => i.ok))
  lines.push(`VERDICT: ${allOk ? 'PASS' : 'FAIL'} — based on the actual runs above only.`)
  return lines.join('\n')
}

/** جاهزية خادم dev حقيقية: اتصال TCP/HTTP فعلي قبل إعلان «الخادم جاهز» (P4) */
export const probeServerReadiness = async (
  url: string,
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<{ ready: boolean; status: number | null; error?: string }> => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 5000)
  const onAbort = () => controller.abort()
  options.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const response = await fetch(url, { signal: controller.signal, mode: 'no-cors' })
    // no-cors: استجابة opaque تعني أن الخادم قبل الاتصال فعلًا — جاهز
    return { ready: true, status: response.type === 'opaque' ? null : response.status }
  } catch (error) {
    return { ready: false, status: null, error: error instanceof Error ? error.message : String(error) }
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onAbort)
  }
}
