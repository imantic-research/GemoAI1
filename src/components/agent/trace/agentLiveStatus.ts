import { useMemo } from 'react'
import { useTranslate } from '../../../i18n/index.js'
import { useSettings } from '../../../services/settings.js'
import { getActiveModelEffort } from '../../../services/providers/store.js'
import { useAgentRuntime } from '../../../services/agent/runtime.js'
import { deriveActivityTimeline } from '../../../services/chat/activity.js'
import type { Step } from '../../../services/chat/view.js'

export type AgentLiveStatus = {
  /** عنوان الحالة الحي — ملصق العملية الملموسة أو «Generating response…» */
  title: string
  /** العملية الحية من العقد الموحّد (نفس ما يعرضه رأس الخط الزمني) */
  active: boolean
  /** طور المحرك الحقيقي (waiting = بانتظار موافقة المستخدم) */
  runtimePhase: 'planning' | 'working' | 'streaming' | 'waiting' | 'done' | 'blocked' | 'idle' | undefined
  since: number
}

export const useAgentLiveStatus = (
  sessionId: string,
  streaming: boolean,
  steps: Step[]
): AgentLiveStatus => {
  const t = useTranslate()
  const runtimePhase = useAgentRuntime((state) => state.sessions[sessionId]?.phase)
  const runtimeSince = useAgentRuntime((state) => state.sessions[sessionId]?.since)
  const thinkingOn = useSettings((state) => state.thinking)
  const effort = thinkingOn ? getActiveModelEffort() : undefined
  const effortLabel = effort
    ? t(
        effort === 'minimal'
          ? 'modelEffortMinimal'
          : effort === 'low'
            ? 'modelEffortLow'
            : effort === 'medium'
              ? 'modelEffortMedium'
              : 'modelEffortHigh'
      )
    : undefined

  const withEffort = (title: string): string => (effortLabel ? `${title} · ${effortLabel}` : title)

  const model = useMemo(
    () => deriveActivityTimeline(steps, { streaming, variant: 'agent' }),
    [steps, streaming]
  )

  const title = useMemo(() => {
    if (runtimePhase === 'waiting') {
      return t('statusWaitingYou')
    }
    if (runtimePhase === 'planning' && !model.active) {
      return withEffort(t('statusPlanning'))
    }
    if (model.active) {
      const label =
        model.active.label.kind === 'text' ? model.active.label.text : t(model.active.label.key)
      return withEffort(label)
    }
    return withEffort(t('actGeneratingResponse'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, runtimePhase, effortLabel, t])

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
