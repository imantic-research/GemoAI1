/**
 * Web Preview Engine（v9.7.2 · Build → Run → Fix 与实时项目预览的共享引擎）：
 * - assembleProjectDocument：把多文件项目（index.html + styles.css + app.js…）
 *   组装成单一 srcdoc 文档 —— CSS/JS 按文件名内联，并注入浏览器桥接脚本；
 * - 桥接脚本（BRIDGE_SOURCE）：console.log/warn/error/info、未捕获异常、
 *   Promise rejection 全部 postMessage 回父窗口；报告页面真实统计；
 *   并支持截图请求（DOM → SVG foreignObject → canvas → JPEG dataURL，纯浏览器零依赖）；
 * - runPreviewOnce：无头运行（隐藏 iframe + 沙盒），收集 console 输出、错误、
 *   页面统计与截图 —— preview_run 工具（智能体自我验证闭环）的数据源；
 * - analyzeScreenshot：截图交给视觉模型做真实「看一眼」（能力可用时），
 *   智能体由此看到自己构建的页面并迭代修复。
 *
 * 诚实边界：截图通过 foreignObject 渲染 DOM —— 外链图片/字体在快照中可能缺失
 * （SVG-as-image 限制），失败时如实返回说明，绝不伪造截图。
 */

export type PreviewFile = { name: string; language?: string; content: string }

export type PreviewConsoleMessage = {
  level: 'log' | 'info' | 'warn' | 'error'
  text: string
  at: number
}

export type PreviewRunStats = {
  elements: number
  textLength: number
  images: number
  links: number
  canvases: number
  blank: boolean
} | null

export type PreviewRunResult = {
  /** 页面是否真实加载并运行（桥接 ready 信号） */
  ok: boolean
  entry: string
  title: string
  messages: PreviewConsoleMessage[]
  errorCount: number
  warningCount: number
  stats: PreviewRunStats
  screenshot: string | null
  screenshotNote: string | null
  loadMs: number
  failure?: string
}

const MAX_MESSAGES = 120
const RUN_VIEWPORT_W = 900
const RUN_VIEWPORT_H = 640

/** 文件集合是否包含 HTML 入口 */
export const hasHtmlEntry = (files: { name: string }[]): boolean =>
  files.some((file) => /\.html?$/i.test(file.name))

/** 多文件 Web 项目（Live Project 面板的门槛：HTML 入口 + 至少两个 Web 文件） */
export const isWebProject = (files: { name: string }[]): boolean =>
  hasHtmlEntry(files) &&
  files.filter((file) => /\.(html?|css|mjs|js)$/i.test(file.name)).length >= 2

// ---------- 桥接脚本（注入 iframe 内部；与父窗口以 postMessage 通信） ----------
// v1.23.0：桥文本单一真源 = bridgeSource.ts（srcdoc 与 Service-Worker 两个
// 服务路径共用同一协议文本 —— 拼装方式不同，消息契约字节级一致）。

import { assembleProjectRuntime } from './projectRuntime.js'

// ---------- 项目组装（v1.23.0 根修：真实项目运行时） ----------
// 组装单一真源 = projectRuntime.ts（全路径解析 + blob 资产 + import map 模块图 +
// 缺失诊断）。此处保留兼容导出 —— 面板 / preview_run / E2E 全部同一引擎。

export type AssembledProject = {
  doc: string
  entry: string
  inlined: string[]
  /** v1.23.0：解析到已发布资产的引用（诊断） */
  rewritten: string[]
  /** v1.23.0：项目里缺失的引用（已作为真实 console.error 注入页面） */
  missing: string[]
  /** v1.23.0：诚实警告（环境边界 / 无法静态解析的导入） */
  warnings: string[]
  /** v1.23.0：为本项目创建的 blob 数（releaseProjectBlobs 释放） */
  blobCount: number
}

export const assembleProjectDocument = (
  files: PreviewFile[],
  entryHint?: string,
  runId = '',
  options?: { createBlobs?: boolean }
): AssembledProject | null =>
  assembleProjectRuntime({ files, entryHint, runId, createBlobs: options?.createBlobs })

export { releaseProjectBlobs } from './projectRuntime.js'

// ---------- 截图渲染（父窗口侧：沙盒 opaque origin 会污染 canvas，同源父窗口不会） ----------

/** SVG 字符串 → JPEG dataURL（父窗口里完成：data: URL 方式 —— Chrome 对 blob: SVG
 *  会污染 canvas，对自包含 data: SVG 不污染（dom-to-image 同款路线）；超长 SVG 如实报错） */
export const renderSvgToJpeg = (svg: string, width: number, height: number): Promise<{ dataUrl?: string; error?: string }> =>
  new Promise((resolve) => {
    try {
      if (svg.length > 1_500_000) {
        resolve({ error: `svg too large (${Math.round(svg.length / 1000)}KB) to snapshot` })
        return
      }
      const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
      const img = new Image()
      let settled = false
      const finish = (payload: { dataUrl?: string; error?: string }) => {
        if (settled) {
          return
        }
        settled = true
        resolve(payload)
      }
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas')
          canvas.width = width
          canvas.height = height
          const ctx = canvas.getContext('2d')
          if (!ctx) {
            finish({ error: 'no 2d context' })
            return
          }
          ctx.fillStyle = '#ffffff'
          ctx.fillRect(0, 0, width, height)
          ctx.drawImage(img, 0, 0)
          finish({ dataUrl: canvas.toDataURL('image/jpeg', 0.72) })
        } catch (error) {
          finish({ error: `canvas: ${error instanceof Error ? error.message : String(error)}` })
        }
      }
      img.onerror = () => finish({ error: 'svg render failed' })
      setTimeout(() => finish({ error: 'render timed out' }), 5000)
      img.src = url
    } catch (error) {
      resolve({ error: `render failed: ${error instanceof Error ? error.message : String(error)}` })
    }
  })

// ---------- 无头运行（preview_run 数据源） ----------

type RunOptions = {
  entry?: string
  /** 加载完成后的静默观察窗（等迟到的错误） */
  settleMs?: number
  timeoutMs?: number
  captureScreenshot?: boolean
  signal?: AbortSignal
  /**
   * v1.23.0（根修）：真实项目服务器运行 —— 提供会话 id 时，文件先发布到
   * previewServer（Service Worker HTTP 服务器），iframe 以真实 URL 加载：
   * 相对路径 / ES modules / 图片 / 字体 / CSS url() / 多页导航 / 查询串
   * 全部按浏览器原生语义解析（srcdoc 组装做不到的正是这些）。
   * 服务器不可用（file:// 等）时自动回落 srcdoc 组装 —— 行为不丢。
   */
  serverSessionId?: string
}

/** 单次无头运行：加载 → 静默窗 → （可选）截图 → 汇总结果。绝不抛异常。 */
export const runPreviewOnce = async (files: PreviewFile[], options: RunOptions = {}): Promise<PreviewRunResult> => {
  const startedAt = Date.now()
  const runId = `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
  const assembled = assembleProjectDocument(files, options.entry, runId)
  if (!assembled) {
    return {
      ok: false,
      entry: options.entry ?? '',
      title: '',
      messages: [],
      errorCount: 0,
      warningCount: 0,
      stats: null,
      screenshot: null,
      screenshotNote: null,
      loadMs: 0,
      failure: 'no-html-entry',
    }
  }
  const settleMs = options.settleMs ?? 2400
  // v9.7.5：等 loaded（封顶 8s）+ 静默窗 + 桥内落定（字体/图片/双 rAF）后，墙钟相应放宽
  const timeoutMs = options.timeoutMs ?? 26_000

  return new Promise<PreviewRunResult>((resolve) => {
    const messages: PreviewConsoleMessage[] = []
    let stats: PreviewRunStats = null
    let title = ''
    let ready = false
    let loaded = false
    let screenshot: string | null = null
    let screenshotNote: string | null = null
    let frame: HTMLIFrameElement | null = null
    let settleTimer = 0 as unknown as ReturnType<typeof setTimeout>
    let loadWaitTimer = 0 as unknown as ReturnType<typeof setTimeout>
    let snapTimer = 0 as unknown as ReturnType<typeof setTimeout>
    let hardTimer = 0 as unknown as ReturnType<typeof setTimeout>
    let finished = false
    let settleStarted = false
    // v1.23.0：服务器模式发布的临时项目 id —— finish 时撤销（资源回收）
    let serverRunProjectId: string | null = null

    const clearTimers = () => {
      clearTimeout(settleTimer)
      clearTimeout(loadWaitTimer)
      clearTimeout(snapTimer)
      clearTimeout(hardTimer)
    }

    const finish = () => {
      if (finished) {
        return
      }
      finished = true
      window.removeEventListener('message', onMessage)
      options.signal?.removeEventListener('abort', onAbort)
      if (frame) {
        frame.remove()
      }
      clearTimers()
      if (serverRunProjectId) {
        void import('./previewServer.js').then(({ unpublishPreviewProject }) =>
          unpublishPreviewProject(serverRunProjectId!)
        )
      }
      resolve({
        ok: ready,
        entry: assembled.entry,
        title,
        messages: messages.slice(0, MAX_MESSAGES),
        errorCount: messages.filter((message) => message.level === 'error').length,
        warningCount: messages.filter((message) => message.level === 'warn').length,
        stats,
        screenshot,
        screenshotNote,
        loadMs: Date.now() - startedAt,
        ...(ready ? {} : { failure: 'load-timeout' }),
      })
    }
    const onAbort = () => finish()
    /** v9.7.5：ready（可交互）到达后，等 loaded（window.load 全资源就绪，封顶 8s）
     *  再开静默窗 —— 修复旧实现在页面未加载完就开拍、截出「半成品」的问题。 */
    const beginSettleWindow = () => {
      if (settleStarted || finished) {
        return
      }
      settleStarted = true
      clearTimeout(loadWaitTimer)
      settleTimer = setTimeout(() => {
        if (options.captureScreenshot === false) {
          finish()
          return
        }
        try {
          frame?.contentWindow?.postMessage({ source: 'gemo-preview-host', type: 'snap', runId }, '*')
        } catch {
          finish()
          return
        }
        // 截图迟迟不回就放弃（桥内含字体/图片/双 rAF 的完整落定流程，这里兜底放宽到 8s）
        snapTimer = setTimeout(() => {
          screenshotNote = screenshotNote ?? 'screenshot timed out'
          finish()
        }, 8000)
      }, settleMs)
    }
    const onMessage = (event: MessageEvent) => {
      const data = event.data as
        | {
            source?: string
            type?: string
            runId?: string
            level?: string
            text?: string
            stats?: PreviewRunStats & { title?: string }
            dataUrl?: string
            error?: string
            svg?: string
            width?: number
            height?: number
          }
        | null
      if (!data || data.source !== 'gemo-preview' || data.runId !== runId) {
        return
      }
      if (data.type === 'log' && typeof data.text === 'string') {
        const level =
          data.level === 'error' || data.level === 'warn' || data.level === 'info' ? data.level : 'log'
        messages.push({ level, text: data.text, at: Date.now() })
        if (messages.length > MAX_MESSAGES * 2) {
          messages.splice(0, MAX_MESSAGES)
        }
      } else if (data.type === 'ready' || data.type === 'stats') {
        ready = true
        if (data.stats) {
          title = typeof data.stats.title === 'string' ? data.stats.title : title
          const { title: _title, ...rest } = data.stats
          stats = rest
        }
        if (!settleStarted) {
          // ready 已到：等 loaded（最多 8s），到了或超时都开静默窗
          if (loaded) {
            beginSettleWindow()
          } else {
            loadWaitTimer = setTimeout(beginSettleWindow, 8000)
          }
        }
      } else if (data.type === 'loaded') {
        // v9.7.5：window.load 全资源就绪 —— ready 已到则立即开静默窗
        loaded = true
        if (ready && !settleStarted) {
          beginSettleWindow()
        }
      } else if (data.type === 'screenshot-svg' && typeof data.svg === 'string') {
        // v9.7.2：桥只发 SVG 字符串 —— 渲染在本窗口（同源）完成，绕开沙盒 canvas 污染
        void renderSvgToJpeg(data.svg, data.width ?? RUN_VIEWPORT_W, data.height ?? RUN_VIEWPORT_H).then(
          (rendered) => {
            if (rendered.dataUrl) {
              screenshot = rendered.dataUrl
            } else {
              screenshotNote = rendered.error ?? 'screenshot unavailable'
            }
            finish()
          }
        )
      } else if (data.type === 'screenshot') {
        if (typeof data.dataUrl === 'string' && data.dataUrl.startsWith('data:image/')) {
          screenshot = data.dataUrl
        } else {
          screenshotNote = typeof data.error === 'string' ? data.error : 'screenshot unavailable'
        }
        finish()
      }
    }
    window.addEventListener('message', onMessage)
    options.signal?.addEventListener('abort', onAbort, { once: true })
    // 墙钟：组装成功但 ready 迟迟不来（死循环 / 桥被拦）也要如实返回
    hardTimer = setTimeout(finish, timeoutMs)
    // v1.23.0：挂载独立 async —— 服务器模式需要先发布（异步）再加载。
    const attachFrame = async () => {
      try {
        const created = document.createElement('iframe')
        created.setAttribute('sandbox', 'allow-scripts allow-modals')
        created.setAttribute('aria-hidden', 'true')
        created.style.cssText = `position:fixed;left:-99999px;top:0;width:${RUN_VIEWPORT_W}px;height:${RUN_VIEWPORT_H}px;border:0;visibility:hidden;pointer-events:none;`
        // 真实服务器路径 —— 先发布再以 URL 加载；发布失败回落 srcdoc。
        if (options.serverSessionId) {
          try {
            const { publishPreviewProject, previewServerUrl } = await import('./previewServer.js')
            const runProjectId = `run:${options.serverSessionId}:${runId}`
            const published = await publishPreviewProject(runProjectId, files, assembled.entry)
            if (published.ok) {
              serverRunProjectId = runProjectId
              created.src = previewServerUrl(runProjectId, assembled.entry, runId)
            }
          } catch {
            serverRunProjectId = null
          }
        }
        if (!serverRunProjectId) {
          created.srcdoc = assembled.doc
        }
        frame = created
        document.body.appendChild(created)
      } catch {
        finish()
      }
    }
    void attachFrame()
    // v9.7.5：静默窗不再从「挂载即计时」开始 —— 由 beginSettleWindow 在
    // ready + loaded（或封顶 8s）之后启动，截图永远发生在页面真正加载完之后。
  })
}

// ---------- 视觉分析（智能体「看到」自己构建的页面） ----------

/**
 * 截图 → 视觉模型：描述页面真实渲染状态（空白 / 布局破碎 / 可见内容）。
 * 返回 null 表示视觉通道不可用（模型不支持图片 / 请求失败）—— 调用方如实降级。
 */
export const analyzeScreenshot = async (
  context: import('../providers/types.js').ProviderContext,
  model: string,
  dataUrl: string,
  signal?: AbortSignal
): Promise<string | null> => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 30_000)
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const { completeText } = await import('../api/openai.js')
    const raw = await completeText(
      context,
      {
        model,
        // v1.42.0：420 → 3000（验收标准：正文生成类请求一律 ≥ 3000）
        max_tokens: 3000,
        temperature: 0.1,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: 'This is a screenshot of a web page an AI agent just built, rendered in a sandboxed browser (external images and web fonts may be missing from the snapshot — ignore those). Describe FACTUALLY in at most 6 short lines: (1) is the page blank or broken? (2) what content/sections are actually visible? (3) any obvious layout problems (overlap, overflow, unreadable contrast)? Be specific and terse. No praise, no suggestions unless something is broken.',
              },
              { type: 'image_url', image_url: { url: dataUrl } },
            ],
          },
        ],
      },
      controller.signal
    )
    const text = raw.trim()
    return text.length > 0 ? text.slice(0, 1200) : null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}
