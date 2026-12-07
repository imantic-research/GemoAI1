/**
 * useAgentLiveStatus — v1.21.0 (user spec Parts 3/8/9 — rewrite from the root).
 *
 * مصدر عنوان الحالة الحي الوحيد، مربوط الآن بعقد النشاط الموحّد
 * (deriveActivityTimeline) — نفس الملصق الذي يعرضه رأس GemoActivityTimeline،
 * فلا يمكن أن تختلف الحالة عن الخط الزمني (Part 9: mapping واحد موثوق):
 *
 *  1) انتظار موافقة المستخدم — حالة حقيقية تعطّل التقدم، تعلو على كل شيء؛
 *  2) المحرك يخطط (طور planning الحقيقي من آلة الأطوار)؛
 *  3) عملية ملموسة نشطة من أحداث حقيقية — «Creating index.html» /
 *     «Searching the web» / «Running verification» … (لا أسماء أدوات خام)؛
 *  4) البث مستمر بلا عملية ملموسة → «Generating response…» — مؤشر واحد هادئ.
 *
 * v1.21.0 إصلاح جذر (Part 2/8): «Continuing» و«still working — the model is
 * taking longer than usual» محذوفان تماماً من الجذر. لم يعد هناك نص بطيء
 * يُضاف فوق العنوان ولا رسائل انتظار متكررة: عندما لا يصل نشاط ملموس يبقى
 * العنوان «Generating response…» وحده (ShineText) — مؤشر واحد صادق، وطلب
 * متوقف يظل مميزاً عن كتابة ملف فعلية لأن العنوان مشتق من أحداث حقيقية.
 */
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
  // v1.18.0 توحيد التفكير: بطاقة القوة في سطر الحالة تظهر فقط والمفتاح ON فعلًا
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

  // العقد الموحّد: نفس دالة اشتقاق الخط الزمني — الحالة لا تخترع شيئاً
  const model = useMemo(
    () => deriveActivityTimeline(steps, { streaming, variant: 'agent' }),
    [steps, streaming]
  )

  const title = useMemo(() => {
    // 1) بانتظار موافقة المستخدم — تعلو على كل شيء (حالة حقيقية)
    if (runtimePhase === 'waiting') {
      return t('statusWaitingYou')
    }
    // 2) المحرك يخطط (طور محرك حقيقي؛ بلوكات الخطة تُظهر «Planning» تفصيلياً في الرأس)
    if (runtimePhase === 'planning' && !model.active) {
      return withEffort(t('statusPlanning'))
    }
    // 3) عملية ملموسة نشطة من أحداث حقيقية — ملصق الرأس نفسه (لا أسماء خام)
    if (model.active) {
      const label =
        model.active.label.kind === 'text' ? model.active.label.text : t(model.active.label.key)
      return withEffort(label)
    }
    // 4) البث مستمر بلا عملية ملموسة — مؤشر واحد هادئ وصادق (يحل محل
    //    «Continuing» / «Working» / «Analyzing» المتناثرة سابقاً)
    return withEffort(t('actGeneratingResponse'))
    // model.active داخل الاعتماديات: العنوان يتغير مع كل عملية جديدة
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
