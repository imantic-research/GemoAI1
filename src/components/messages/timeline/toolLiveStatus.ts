import { useMemo } from 'react'
import { useTranslate } from '../../../i18n/index.js'
import { useSettings } from '../../../services/settings.js'
import { getActiveModelEffort } from '../../../services/providers/store.js'
import { useToolRuntime } from '../../../services/tools/toolRuntime.js'
import { deriveActivityTimeline } from '../../../services/chat/activity.js'
import type { Step } from '../../../services/chat/view.js'

export type ToolLiveStatus = {
  /** عنوان الحالة الحي — ملصق العملية الملموسة أو «Generating response…» */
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
  steps: Step[]
): ToolLiveStatus => {
  const t = useTranslate()
  const runtimePhase = useToolRuntime((state) => state.sessions[sessionId]?.phase)
  const runtimeSince = useToolRuntime((state) => state.sessions[sessionId]?.since)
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
    () => deriveActivityTimeline(steps, { streaming, variant: 'tools' }),
    [steps, streaming]
  )

  const title = useMemo(() => {
    if (runtimePhase === 'waiting') {
      return t('statusWaitingProvider')
    }
    if (runtimePhase === 'planning' && !model.active) {
      return withEffort(t('statusPlanning'))
    }
    if (model.active) {
      const { label, params } = model.active
      const text =
        label.kind === 'text' ? label.text : t(label.key, label.params ?? params)
      return withEffort(text)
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
