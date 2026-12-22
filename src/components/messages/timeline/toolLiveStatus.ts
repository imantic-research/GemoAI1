import { useMemo } from 'react'
import { useTranslate, type TranslationKey } from '../../../i18n/index.js'
import { useSettings } from '../../../services/settings.js'
import {
  getActiveModelEffort,
  getActiveModelId,
  getActiveModelInfo,
  useProviders,
} from '../../../services/providers/store.js'
import {
  EFFORT_LEVEL_KEYS,
  resolveReasoningCapabilities,
} from '../../../services/reasoning/capabilities.js'
import { useToolRuntime } from '../../../services/tools/toolRuntime.js'
import { deriveActivityTimeline } from '../../../services/chat/activity.js'
import type { Step } from '../../../services/chat/view.js'

export type ToolLiveStatus = {
  /** عنوان الحالة الحي — ملصق العملية الملموسة أو «Thinking» */
  title: string
  /** العملية الحية من العقد الموحّد (نفس ما يعرضه رأس الخط الزمني) */
  active: boolean
  /** طور الأدوات الحقيقي (waiting = انتظار المزوّد/إعادة الاتصال) */
  runtimePhase: 'planning' | 'working' | 'streaming' | 'waiting' | 'done' | 'blocked' | 'idle' | undefined
  since: number
}

export const useToolLiveStatus = (
  sessionId: string,
  streaming: boolean,
  steps: Step[],
  thinkingEnabled = false
): ToolLiveStatus => {
  const t = useTranslate()
  const rawRuntimePhase = useToolRuntime((state) => state.sessions[sessionId]?.phase)
  const rawRuntimeSince = useToolRuntime((state) => state.sessions[sessionId]?.since)
  // The timeline model is the single source of live state. The tool runtime
  // phase is consulted only while this reply is actually streaming; after
  // settle or reload it can never leave a stale status behind.
  const runtimePhase = streaming ? rawRuntimePhase : undefined
  const runtimeSince = streaming ? rawRuntimeSince : undefined
  const thinkingSetting = useSettings((state) => state.thinking)
  const providers = useProviders((state) => state.providers)
  const activeId = useProviders((state) => state.activeId)
  const provider = providers.find((item) => item.id === activeId)
  const activeModelId = getActiveModelId()
  const modelInfo = activeModelId ? getActiveModelInfo(activeModelId) : null
  const caps = provider
    ? resolveReasoningCapabilities({
        providerId: provider.id,
        providerKind: provider.kind,
        baseUrl: provider.baseUrl,
        model: modelInfo ?? { id: activeModelId ?? provider.id },
      })
    : null
  const thinkingActive = caps?.supportsThinking
    ? thinkingSetting || !caps.canDisable
    : false
  const thinkingLive = thinkingEnabled && thinkingActive
  const rawEffort = thinkingLive ? getActiveModelEffort() : undefined
  const effort = rawEffort && caps?.efforts.includes(rawEffort) ? rawEffort : undefined
  const effortLabel = effort ? t(EFFORT_LEVEL_KEYS[effort] as TranslationKey) : undefined

  const withEffort = (title: string): string => (effortLabel ? `${title} · ${effortLabel}` : title)

  const model = useMemo(
    () => deriveActivityTimeline(steps, { streaming, variant: 'full' }),
    [steps, streaming]
  )

  const title = useMemo(() => {
    if (runtimePhase === 'waiting') {
      return t('statusWaitingProvider')
    }
    if (runtimePhase === 'planning' && !model.active) {
      return thinkingLive ? withEffort(t('statusPlanning')) : t('statusPlanning')
    }
    if (model.active) {
      const { label, params } = model.active
      const text =
        label.kind === 'text' ? label.text : t(label.key, label.params ?? params)
      return withEffort(text)
    }
    return thinkingLive ? withEffort(t('messageThinking')) : t('messageResponding')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, runtimePhase, effortLabel, thinkingLive, t])

  return useMemo(
    () => ({
      title,
      active: model.active !== null,
      runtimePhase,
      since: runtimeSince ?? Date.now(),
    }),
    [title, model, runtimePhase, runtimeSince]
  )
}
