import { create } from 'zustand'
import { createOpenAICompatibleAdapter } from '../../engine/provider/openai.js'
import {
  getActiveModelEffort,
  getActiveModelId,
  getActiveModelInfo,
  getProviderContext,
} from '../../services/providers/store.js'
import { planReasoning } from '../../services/reasoning/planner.js'
import { useSettings } from '../../services/settings.js'

export type ArtifactKind = 'html' | 'svg' | 'markdown' | 'code'

export type ArtifactVersion = {
  id: string
  label: string
  code: string
  createdAt: number
}

export type Artifact = {
  entry: string
  kind: ArtifactKind
  language: string
  versions: ArtifactVersion[]
  activeVersion: number
  draft: string | null
}

type ArtifactsPanelState = {
  artifact: Artifact | null
  aiBusy: boolean
  liveStreaming: boolean
}

export const useArtifactsPanel = create<ArtifactsPanelState>(() => ({
  artifact: null,
  aiBusy: false,
  liveStreaming: false,
}))

const createVersionId = () => `v_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`

export const openArtifact = (
  entry: string,
  artifact: { kind: ArtifactKind; language: string; code: string }
) =>
  useArtifactsPanel.setState((state) => {
    if (state.artifact?.entry === entry) {
      return { artifact: null }
    }
    const version: ArtifactVersion = {
      id: createVersionId(),
      label: 'v1',
      code: artifact.code,
      createdAt: Date.now(),
    }
    return {
      artifact: { ...artifact, entry, versions: [version], activeVersion: 0, draft: null },
      aiBusy: false,
    }
  })

export const closeArtifacts = () => {
  abortEditStream()
  useArtifactsPanel.setState({ artifact: null, aiBusy: false, liveStreaming: false })
}

const liveDismissed = new Set<string>()

export const openLiveArtifact = (
  entry: string,
  artifact: { kind: ArtifactKind; language: string; code: string }
) => {
  settleLiveArtifact(entry)
  if (liveDismissed.has(entry)) {
    const state = useArtifactsPanel.getState()
    if (state.artifact?.entry === entry) {
      editArtifactCode(artifact.code)
    }
    return
  }
  const state = useArtifactsPanel.getState()
  if (state.artifact?.entry === entry) {
    editArtifactCode(artifact.code)
    useArtifactsPanel.setState({ liveStreaming: true })
    return
  }
  useArtifactsPanel.setState((current) => {
    if (current.artifact && current.artifact.entry !== entry && current.artifact.entry.startsWith('live-')) {
    } else if (current.artifact && !current.artifact.entry.startsWith('live-')) {
      return {}
    }
    const version: ArtifactVersion = {
      id: createVersionId(),
      label: 'v1',
      code: artifact.code,
      createdAt: Date.now(),
    }
    return {
      artifact: { ...artifact, entry, versions: [version], activeVersion: 0, draft: null },
      aiBusy: false,
      liveStreaming: true,
    }
  })
}

export const dismissLiveArtifact = (entry: string) => {
  if (entry.startsWith('live-')) {
    liveDismissed.add(entry)
  }
}

export const LIVE_PREVIEW_SETTLE_MS = 450

export const settleLiveArtifact = (entry: string) => {
  const existing = liveSettleTimers.get(entry)
  if (existing) {
    clearTimeout(existing)
  }
  liveSettleTimers.set(
    entry,
    setTimeout(() => {
      liveSettleTimers.delete(entry)
      useArtifactsPanel.setState((state) =>
        state.artifact?.entry === entry ? { liveStreaming: false } : {}
      )
    }, LIVE_PREVIEW_SETTLE_MS)
  )
}

const liveSettleTimers = new Map<string, ReturnType<typeof setTimeout>>()

export const setActiveVersion = (index: number) =>
  useArtifactsPanel.setState((state) => {
    if (!state.artifact || index < 0 || index >= state.artifact.versions.length) {
      return {}
    }
    return { artifact: { ...state.artifact, activeVersion: index, draft: null } }
  })

export const editArtifactCode = (code: string) =>
  useArtifactsPanel.setState((state) => {
    if (!state.artifact) {
      return {}
    }
    return { artifact: { ...state.artifact, draft: code } }
  })

export const saveArtifactVersion = () =>
  useArtifactsPanel.setState((state) => {
    const artifact = state.artifact
    if (!artifact || artifact.draft === null || artifact.draft === artifact.versions[artifact.activeVersion]?.code) {
      return {}
    }
    const version: ArtifactVersion = {
      id: createVersionId(),
      label: `v${artifact.versions.length + 1}`,
      code: artifact.draft,
      createdAt: Date.now(),
    }
    const versions = [...artifact.versions, version]
    return { artifact: { ...artifact, versions, activeVersion: versions.length - 1, draft: null } }
  })

export const discardArtifactDraft = () =>
  useArtifactsPanel.setState((state) => {
    if (!state.artifact) {
      return {}
    }
    return { artifact: { ...state.artifact, draft: null } }
  })

export const syncArtifactFileVersion = (sessionId: string, name: string, content: string): void => {
  useArtifactsPanel.setState((state) => {
    const artifact = state.artifact
    if (!artifact || artifact.draft !== null) {
      return {}
    }
    if (artifact.entry !== `tracker-${sessionId}/${name}`) {
      return {}
    }
    if (currentArtifactCode(artifact) === content) {
      return {}
    }
    const version: ArtifactVersion = {
      id: createVersionId(),
      label: `v${artifact.versions.length + 1}`,
      code: content,
      createdAt: Date.now(),
    }
    return {
      artifact: {
        ...artifact,
        versions: [...artifact.versions, version],
        activeVersion: artifact.versions.length,
        draft: null,
      },
      liveStreaming: false,
    }
  })
}

export const currentArtifactCode = (artifact: Artifact): string =>
  artifact.draft ?? artifact.versions[artifact.activeVersion]?.code ?? ''

const stripFences = (text: string): string => {
  const match = text.match(/^\s*```[\w-]*\r?\n([\s\S]*?)\r?\n?```\s*$/)
  return match ? match[1] : text
}

let editStreamAbort: AbortController | null = null
export const abortEditStream = () => {
  editStreamAbort?.abort()
  editStreamAbort = null
}

export const requestArtifactEdit = async (instruction: string): Promise<boolean> => {
  const state = useArtifactsPanel.getState()
  const artifact = state.artifact
  if (!artifact || state.aiBusy || !instruction.trim()) {
    return false
  }
  const model = getActiveModelId()
  const original = currentArtifactCode(artifact)
  const entry = artifact.entry
  useArtifactsPanel.setState({ aiBusy: true })
  useArtifactsPanel.setState({ liveStreaming: true })
  settleLiveArtifact(entry)
  const context = getProviderContext()
  const controller = new AbortController()
  editStreamAbort = controller
  try {
    const isAnthropicHost = /api\.anthropic\.com/i.test(context.baseUrl)
    const adapter = createOpenAICompatibleAdapter({
      id: context.id,
      baseUrl: context.baseUrl,
      apiKey: context.apiKey,
      ...(isAnthropicHost
        ? { headers: { 'x-api-key': context.apiKey, 'anthropic-version': '2023-06-01' } }
        : {}),
    })
    const plan = planReasoning({
      requested: useSettings.getState().thinking === true,
      effort: getActiveModelEffort(),
      providerId: context.id,
      providerKind: context.kind,
      baseUrl: context.baseUrl,
      model: getActiveModelInfo(model) ?? { id: model },
    })
    let acc = ''
    for await (const event of adapter.stream({
      model,
      messages: [
        {
          role: 'system',
          content:
            'You edit files inside a canvas. Apply the user instruction to the file and return the COMPLETE updated file only — no explanations, no markdown fences.',
        },
        {
          role: 'user',
          content: `File (${artifact.kind || artifact.language}):\n\n${original}\n\nInstruction: ${instruction.trim()}`,
        },
      ],
      temperature: 0.3,
      ...(Object.keys(plan.wire).length > 0 ? { extraBody: plan.wire } : {}),
      signal: controller.signal,
    })) {
      if (useArtifactsPanel.getState().artifact?.entry !== entry) {
        return false
      }
      if (event.type === 'text.delta') {
        acc += event.text
        editArtifactCode(acc)
        settleLiveArtifact(entry)
      }
    }
    if (useArtifactsPanel.getState().artifact?.entry !== entry) {
      return false
    }
    const cleaned = acc.trim().length > 0 ? stripFences(acc) : original
    useArtifactsPanel.setState((s) => {
      const current = s.artifact
      if (!current || current.entry !== entry) {
        return {}
      }
      const version: ArtifactVersion = {
        id: createVersionId(),
        label: `v${current.versions.length + 1}`,
        code: cleaned,
        createdAt: Date.now(),
      }
      const versions = [...current.versions, version]
      return { artifact: { ...current, versions, activeVersion: versions.length - 1, draft: null } }
    })
    return true
  } catch {
    if (useArtifactsPanel.getState().artifact?.entry === entry) {
      editArtifactCode(original)
    }
    settleLiveArtifact(entry)
    return false
  } finally {
    if (editStreamAbort === controller) {
      editStreamAbort = null
    }
    useArtifactsPanel.setState({ aiBusy: false })
    settleLiveArtifact(entry)
  }
}
