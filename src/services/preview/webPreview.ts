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

export const hasHtmlEntry = (files: { name: string }[]): boolean =>
  files.some((file) => /\.html?$/i.test(file.name))

export const isWebProject = (files: { name: string }[]): boolean =>
  hasHtmlEntry(files) &&
  files.filter((file) => /\.(html?|css|mjs|js)$/i.test(file.name)).length >= 2

import { assembleProjectRuntime } from './projectRuntime.js'

export type AssembledProject = {
  doc: string
  entry: string
  inlined: string[]
  rewritten: string[]
  missing: string[]
  warnings: string[]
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

type RunOptions = {
  entry?: string
  settleMs?: number
  timeoutMs?: number
  captureScreenshot?: boolean
  signal?: AbortSignal
  serverSessionId?: string
}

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
          if (loaded) {
            beginSettleWindow()
          } else {
            loadWaitTimer = setTimeout(beginSettleWindow, 8000)
          }
        }
      } else if (data.type === 'loaded') {
        loaded = true
        if (ready && !settleStarted) {
          beginSettleWindow()
        }
      } else if (data.type === 'screenshot-svg' && typeof data.svg === 'string') {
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
    hardTimer = setTimeout(finish, timeoutMs)
    const attachFrame = async () => {
      try {
        const created = document.createElement('iframe')
        created.setAttribute('sandbox', 'allow-scripts allow-modals')
        created.setAttribute('aria-hidden', 'true')
        created.style.cssText = `position:fixed;left:-99999px;top:0;width:${RUN_VIEWPORT_W}px;height:${RUN_VIEWPORT_H}px;border:0;visibility:hidden;pointer-events:none;`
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
  })
}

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
    const { offReasoningWire } = await import('../reasoning/planner.js')
    const reasoning = offReasoningWire(context, model)
    const raw = await completeText(
      context,
      {
        model,
        max_tokens: 3000,
        temperature: 0.1,
        ...(Object.keys(reasoning).length > 0 ? { reasoning } : {}),
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: 'This is a screenshot of a web page the AI assistant just built in this chat, rendered in a sandboxed browser (external images and web fonts may be missing from the snapshot — ignore those). Describe FACTUALLY in at most 6 short lines: (1) is the page blank or broken? (2) what content/sections are actually visible? (3) any obvious layout problems (overlap, overflow, unreadable contrast)? Be specific and terse. No praise, no suggestions unless something is broken.',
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
