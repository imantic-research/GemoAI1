import { create } from 'zustand'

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
  entry: string
  title: string
  files: LiveProjectFile[]
  activeFile: string
  device: LiveProjectDevice
  sessionId?: string
  serverBase?: string | null
  serverEntry?: string
}

type WebProjectState = {
  project: LiveProject | null
  reloadKey: number
  consoleLines: LiveProjectConsoleLine[]
  consoleOpen: boolean
  building: boolean
}

export const useWebProject = create<WebProjectState>(() => ({
  project: null,
  reloadKey: 0,
  consoleLines: [],
  consoleOpen: false,
  building: false,
}))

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
  sessionId?: string,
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

export const syncLiveProjectFile = (
  sessionId: string,
  file: { name: string; language: string; content: string }
): void => {
  const state = useWebProject.getState()
  const project = state.project
  if (!project || project.sessionId !== sessionId) {
    return
  }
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
