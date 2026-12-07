import { create } from 'zustand'

/**
 * Live Project State（v9.7.2 实时项目预览）：
 * 智能体交付多文件 Web 项目（index.html + styles.css + app.js…）后，
 * 消息交付卡出现「打开实时项目」入口 → 本 store 持有项目文件快照与面板状态：
 * - 文件树选中、设备视口（desktop / tablet / mobile）、重载键；
 * - 面板内编辑（setProjectFile）→ WebProjectPanel 重新组装 srcdoc 实时刷新；
 * - console 桥（appendConsoleLine）：面板 iframe 里的日志/错误实时进入底部控制台条。
 * 文件快照来自交付内容（会话内内存态），不落盘 —— 原件仍在交付面板与工作区。
 */

export type LiveProjectFile = {
  name: string
  language: string
  content: string
}

export type LiveProjectDevice = 'desktop' | 'tablet' | 'mobile'

export type LiveProjectConsoleLine = {
  level: 'log' | 'info' | 'warn' | 'error'
  text: string
  at: number
}

type LiveProject = {
  /** 稳定入口键（再次打开同一项目 = 收起） */
  entry: string
  title: string
  files: LiveProjectFile[]
  activeFile: string
  device: LiveProjectDevice
  /** v1.22.0：项目归属会话 —— 智能体写入工作区时按会话实时同步（跨会话不串） */
  sessionId?: string
  /**
   * v1.23.0（根修）：真实预览服务器基址（/__gemo-preview/<sessionId>/<entry>）——
   * 存在时面板 iframe 用真实 URL 加载（相对路径 / ES modules / 图片 / 字体 /
   * 多页导航全原生）；null = 服务器不可用（file:// 等），回落 srcdoc 组装。
   */
  serverBase?: string | null
  /** v1.23.0：服务器模式下发布的 HTML 入口（相对 serverBase 的路径） */
  serverEntry?: string
}

type WebProjectState = {
  project: LiveProject | null
  /** iframe 重载键（刷新 / 文件变更后 +1） */
  reloadKey: number
  consoleLines: LiveProjectConsoleLine[]
  consoleOpen: boolean
  /**
   * v1.46.0（用户命令 «لما يكتب كود يظهر skeleton احترافي وبعد ما يكمل تختفي بأنيميشن»）：
   * 智能体写入进行中 —— 面板保持骨架屏，不把半截文档渲染成黑白裸页。
   * syncLiveProjectFile 置 true 并重置静默计时；静默 LIVE_BUILD_SETTLE_MS 或
   * 回合结束（finishLiveProjectBuild）后回落 false → 面板提交最终文档 + 揭幕动画。
   */
  building: boolean
}

export const useWebProject = create<WebProjectState>(() => ({
  project: null,
  reloadKey: 0,
  consoleLines: [],
  consoleOpen: false,
  building: false,
}))

/** 构建静默窗口：最后一次文件写入后停手这么久，才算「写完了」 */
export const LIVE_BUILD_SETTLE_MS = 1400

let buildSettleTimer: ReturnType<typeof setTimeout> | null = null

const armBuildSettle = () => {
  if (buildSettleTimer) {
    clearTimeout(buildSettleTimer)
  }
  buildSettleTimer = setTimeout(() => {
    buildSettleTimer = null
    useWebProject.setState({ building: false })
  }, LIVE_BUILD_SETTLE_MS)
}

export const openLiveProject = (
  entry: string,
  title: string,
  files: LiveProjectFile[],
  /** v1.22.0：归属会话（实时同步路由键） */
  sessionId?: string,
  /** v1.23.0：真实预览服务器基址 + 入口（可选 —— null/undefined = srcdoc 回落） */
  server?: { base: string; entry: string }
) =>
  useWebProject.setState((state) => {
    if (state.project?.entry === entry) {
      return { project: null, consoleLines: [], consoleOpen: false }
    }
    if (files.length === 0) {
      return {}
    }
    const html = files.find((file) => /^index\.html?$/i.test(file.name))
    return {
      project: {
        entry,
        title: title || 'Live project',
        files,
        activeFile: html?.name ?? files[0]!.name,
        device: 'desktop',
        // v1.22.0：打开入口传 sessionId（可选参数）—— 实时同步按会话归属路由
        sessionId,
        ...(server ? { serverBase: server.base, serverEntry: server.entry } : { serverBase: null }),
      },
      reloadKey: state.reloadKey + 1,
      consoleLines: [],
      consoleOpen: false,
    }
  })

export const closeWebProject = () => {
  const project = useWebProject.getState().project
  // v1.23.0：关闭面板 = 撤销发布（服务器 404，不留孤儿项目）
  if (project?.sessionId && project.serverBase) {
    void import('./previewServer.js').then(({ unpublishPreviewProject }) =>
      unpublishPreviewProject(project.sessionId!)
    )
  }
  useWebProject.setState({ project: null, consoleLines: [], consoleOpen: false, building: false })
  if (buildSettleTimer) {
    clearTimeout(buildSettleTimer)
    buildSettleTimer = null
  }
}

export const setProjectDevice = (device: LiveProjectDevice) =>
  useWebProject.setState((state) => (state.project ? { project: { ...state.project, device } } : {}))

export const setActiveProjectFile = (name: string) =>
  useWebProject.setState((state) =>
    state.project && state.project.files.some((file) => file.name === name)
      ? { project: { ...state.project, activeFile: name } }
      : {}
  )

/** 面板内编辑文件内容（实时刷新预览由组件按 reloadKey 驱动） */
export const setProjectFile = (name: string, content: string) =>
  useWebProject.setState((state) => {
    if (!state.project) {
      return {}
    }
    return {
      project: {
        ...state.project,
        files: state.project.files.map((file) => (file.name === name ? { ...file, content } : file)),
      },
    }
  })

export const reloadWebProject = () =>
  useWebProject.setState((state) => ({ reloadKey: state.reloadKey + 1, consoleLines: [] }))

/**
 * v1.46.0（用户命令 «لما يكتب كود يظهر skeleton ... وبعد ما يكمل تختفي بأنيميشن»）：
 * 智能体回合结束 → 立即结束构建态（不等静默计时），面板立刻提交最终文档。
 * 非归属会话调用无副作用；面板未打开时仅清理计时器。
 */
export const finishLiveProjectBuild = (sessionId?: string): void => {
  if (buildSettleTimer) {
    clearTimeout(buildSettleTimer)
    buildSettleTimer = null
  }
  useWebProject.setState((state) => {
    if (sessionId && state.project && state.project.sessionId !== sessionId) {
      return {}
    }
    return state.building ? { building: false } : {}
  })
}

/**
 * v1.22.0（用户投诉 #6 根修）：智能体写入/修改工作区文件 → 打开中的 Live Project
 * 实时同步该文件并刷新 iframe。旧行为：预览持有交付时刻快照，后续写入永远
 * 不出现（用户看到的是「文件不完整 / 不出现」的旧页面）。同步语义：
 * - 面板未打开 → 无操作（openLiveProject 打开时从工作区读最新，已经覆盖）。
 * - 面板打开但归属别的会话 → 无操作（多会话隔离，Part 9）。
 * - 归属同会话 → 更新（或新增）该文件快照 + reloadKey+1 → WebProjectPanel 重装配。
 * v1.46.0：写入期间 building=true —— 面板保持骨架屏，绝不渲染半截文档
 * （黑白裸页根修）；静默 LIVE_BUILD_SETTLE_MS 后自动收敛。
 */
export const syncLiveProjectFile = (
  sessionId: string,
  file: { name: string; language: string; content: string }
): void => {
  const state = useWebProject.getState()
  const project = state.project
  if (!project || project.sessionId !== sessionId) {
    return
  }
  // v1.23.0（根修）：服务器模式 —— 先把文件真实发布到预览服务器（no-store：
  // 下一次 iframe 加载必然取到最新内容），再 bump reloadKey 触发重载。
  if (project.serverBase) {
    void import('./previewServer.js')
      .then(({ upsertPreviewFile }) => upsertPreviewFile(sessionId, file.name, file.content))
      .catch(() => {})
  }
  useWebProject.setState((latest) => {
    const current = latest.project
    if (!current || current.sessionId !== sessionId) {
      return {}
    }
    const exists = current.files.some((entry) => entry.name === file.name)
    const files = exists
      ? current.files.map((entry) => (entry.name === file.name ? { ...entry, content: file.content } : entry))
      : [...current.files, file]
    return {
      project: { ...current, files },
      reloadKey: latest.reloadKey + 1,
      building: true,
    }
  })
  armBuildSettle()
}

const MAX_CONSOLE_LINES = 200

export const appendConsoleLine = (line: LiveProjectConsoleLine) =>
  useWebProject.setState((state) => {
    const lines = [...state.consoleLines, line]
    if (lines.length > MAX_CONSOLE_LINES) {
      lines.splice(0, lines.length - MAX_CONSOLE_LINES)
    }
    return { consoleLines: lines, consoleOpen: line.level === 'error' ? true : state.consoleOpen }
  })

export const clearConsole = () => useWebProject.setState({ consoleLines: [] })

export const toggleConsole = () =>
  useWebProject.setState((state) => ({ consoleOpen: !state.consoleOpen }))
