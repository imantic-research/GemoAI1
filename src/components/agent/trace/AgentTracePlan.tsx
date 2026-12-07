"use client"

/**
 * AgentTracePlan — 执行计划卡（v1.57.0 按用户截图精确重建草稿审批态）。
 *
 * 参考图（用户实拍 + ChatGPT 同款）：头行「Plan」+ 右侧「0/13」进度计数，
 * 下面是**可勾选**的步骤清单（圆角复选框，点行即切换），底部一排操作：
 * 「Unselect all」（全部取消勾选）+「Done」（批准执行选中步骤）。
 *
 * v1.57.0 变更（逻辑向后兼容，批准路径零破坏）：
 *  - draft 态从「只读清单 + Approve/Edit/Cancel」升级为**逐项勾选**审批：
 *    默认全选；Done 只执行勾选的步骤（approvePlan 的 editedItems 契约不变 ——
 *    传入选中行的文本，执行器照旧逐项注入指令）；
 *  - 「Unselect all」/「Select all」一键切换全部勾选；
 *  - 批准走**系统审批链**：与工具审批同一通知基础设施（notifications store）
 *    落一条 plan 批准记录 —— 时间线可审计（用户规格 «fix plan with system approval tool»）；
 *  - 编辑入口保留（底部 ghost 按钮），Cancel 由输入框继续追问自然取代
 *    （ChatGPT 同款：不放 Cancel 主按钮，避免误触毁掉整个草稿）。
 *  - running / done / cancelled 态不变（v1.54.0 逐字保留）。
 */
import { memo, useState } from 'react'
import clsx from 'clsx'
import { Check } from 'lucide-react'
import { useTranslate } from '../../../i18n/index.js'
import type { PlanStepPart } from '../../../services/agent/types.js'
import { approvePlan, cancelPlan } from '../../../services/agent/plan.js'
import { notifySystem } from '../../../services/notifications/store.js'
import { ChevronDown, CircleCheckIcon, CircleXIcon, ClipboardListIcon } from 'lucide-react'

import { Button } from '@/components/ui/button.js'
import { toolDisplayLabel } from './shared.js'
import styles from './AgentTracePlan.module.css'

const StepRow = ({
  text,
  status,
  tools,
  retries,
  t,
}: {
  text: string
  status: 'pending' | 'active' | 'done' | 'failed'
  tools?: string[]
  retries?: number
  t: ReturnType<typeof useTranslate>
}) => (
  <li
    className={clsx(
      styles.step,
      status === 'done' && styles.stepDone,
      status === 'failed' && styles.stepFailed
    )}
  >
    <span className={styles.stepIcon} aria-hidden>
      {status === 'done' ? (
        <CircleCheckIcon />
      ) : status === 'active' ? (
        <span className={styles.spinner} />
      ) : status === 'failed' ? (
        <CircleXIcon />
      ) : (
        <span className={styles.circle} />
      )}
    </span>
    <span className={styles.stepText}>{text}</span>
    {tools && tools.length > 0 ? (
      <span className={styles.stepTools}>
        {tools.slice(0, 3).map((tool) => (
          <code key={tool} className={styles.toolTag}>
            {toolDisplayLabel(tool, t)}
          </code>
        ))}
      </span>
    ) : null}
    {status === 'failed' && retries ? (
      <span className={styles.retried}>{t('planRetried', { count: String(retries) })}</span>
    ) : null}
  </li>
)

export const AgentTracePlan = memo(function AgentTracePlan({
  step,
  sessionId,
}: {
  step: PlanStepPart
  sessionId: string
  /** 兼容旧签名（卡状设计不需要） */
  isLast?: boolean
}) {
  const t = useTranslate()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  // v1.57.0：逐项勾选审批 —— 默认全选；勾选集合是「Done 会执行哪些步骤」的真源。
  const [selected, setSelected] = useState<Set<number>>(() => new Set(step.items.map((_, index) => index)))
  // 完成步骤自动折叠：运行中只保留「进行中 + 待办」；整单完成后折叠为摘要行。
  const [expanded, setExpanded] = useState(false)
  const doneCount = step.items.filter((item) => item.status === 'done').length
  const progress = step.items.length > 0 ? Math.round((doneCount / step.items.length) * 100) : 0
  const running = step.state === 'running'
  const finished = step.state === 'done'
  const cancelled = step.state === 'cancelled'
  const draftState = step.state === 'draft'
  const live = running || draftState
  // 开合语义：draft/running 展开，done/cancelled 折叠；用户点过之后以用户为准。
  const [userOpen, setUserOpen] = useState<boolean | null>(null)
  const open = userOpen ?? live
  const collapsedDone = running && !expanded ? doneCount : finished && !expanded ? step.items.length : 0
  const visibleItems = expanded
    ? step.items
    : running
      ? step.items.filter((item) => item.status !== 'done')
      : finished
        ? []
        : step.items

  const head = (
    <button
      type="button"
      className={styles.head}
      aria-expanded={open}
      onClick={() => setUserOpen(!open)}
    >
      <span className={styles.headIcon} aria-hidden>
        <ClipboardListIcon />
      </span>
      <span className={styles.title}>{step.title || t('planCardTitle')}</span>
      {draftState ? null : (
        <span className={styles.count}>
          {running || finished
            ? t('planProgress', { done: String(doneCount), total: String(step.items.length) })
            : cancelled
              ? t('planCancelled')
              : null}
        </span>
      )}
      <span className={clsx(styles.chevron, open && styles.chevronOpen)} aria-hidden>
        <ChevronDown size={16} strokeWidth={1.8} />
      </span>
    </button>
  )

  const progressBar =
    running || finished ? (
      <div
        className={styles.progressTrack}
        role="progressbar"
        aria-valuenow={progress}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className={styles.progressFill}
          style={{ width: `${finished ? 100 : progress}%` }}
        />
      </div>
    ) : null

  const list = (items: PlanStepPart['items']) => (
    <ol className={styles.steps}>
      {items.map((item, index) => (
        <StepRow
          key={index}
          text={item.text}
          status={item.status}
          tools={item.tools}
          retries={item.retries}
          t={t}
        />
      ))}
    </ol>
  )

  // ---------- v1.57.0 draft：截图同款「勾选清单 + Unselect all / Done」 ----------
  if (draftState) {
    const toggleRow = (index: number) => {
      setSelected((prev) => {
        const next = new Set(prev)
        if (next.has(index)) {
          next.delete(index)
        } else {
          next.add(index)
        }
        return next
      })
    }
    const allSelected = selected.size === step.items.length
    const selectedItems = step.items
      .map((item, index) => ({ item, index }))
      .filter(({ index }) => selected.has(index))
      .map(({ item }) => item.text)
    const approveSelected = () => {
      if (selectedItems.length === 0) {
        return
      }
      // 系统审批链：计划批准与工具审批同一审计基础设施 —— 通知中心落一条
      // 真实记录（执行什么、几步），时间线可回溯（不阻塞、不伪装）。
      notifySystem(
        { key: 'planApprovedTitle' },
        { key: 'planApprovedBody', params: { count: String(selectedItems.length) } }
      )
      void approvePlan(sessionId, step.id, selectedItems)
    }

    if (editing) {
      return (
        <div className="flex flex-col gap-2">
          <div className={styles.card}>
            {head}
            <div className="flex flex-col gap-1.5 p-3">
              <textarea
                className="w-full resize-y rounded-md border-0 bg-transparent p-1 font-mono text-xs leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/60"
                value={draft}
                rows={Math.min(10, draft.split('\n').length + 1)}
                onChange={(event) => setDraft(event.target.value)}
                placeholder={'1. …\n2. …'}
                spellCheck={false}
              />
              <div className="flex items-center justify-end gap-1.5">
                <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
                  {t('cancel')}
                </Button>
                <Button
                  size="sm"
                  onClick={() => {
                    // 逐字迁移：行首编号剥离 + 短行过滤；编辑后默认全选新清单
                    const items = draft
                      .split('\n')
                      .map((line) => line.replace(/^\s*\d+[.)]\s*/, '').trim())
                      .filter((line) => line.length > 2)
                    if (items.length >= 1) {
                      notifySystem(
                        { key: 'planApprovedTitle' },
                        { key: 'planApprovedBody', params: { count: String(items.length) } }
                      )
                      void approvePlan(sessionId, step.id, items)
                      setEditing(false)
                    }
                  }}
                >
                  {t('planApprove')}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )
    }

    return (
      <div className={styles.card}>
        {head}
        <ol className={clsx(styles.steps, styles.selectable)}>
          {step.items.map((item, index) => {
            const checked = selected.has(index)
            return (
              <li key={index}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={checked}
                  className={clsx(styles.step, styles.stepSelectable)}
                  onClick={() => toggleRow(index)}
                >
                  <span className={clsx(styles.checkbox, checked && styles.checkboxOn)} aria-hidden>
                    {checked ? <Check size={12} strokeWidth={2.6} /> : null}
                  </span>
                  <span className={clsx(styles.stepText, !checked && styles.stepTextOff)}>
                    {item.text}
                  </span>
                  {item.tools && item.tools.length > 0 ? (
                    <span className={styles.stepTools}>
                      {item.tools.slice(0, 3).map((tool) => (
                        <code key={tool} className={styles.toolTag}>
                          {toolDisplayLabel(tool, t)}
                        </code>
                      ))}
                    </span>
                  ) : null}
                </button>
              </li>
            )
          })}
        </ol>
        <div className={styles.footer}>
          <button
            type="button"
            className={styles.footerGhost}
            onClick={() =>
              setSelected(allSelected ? new Set<number>() : new Set(step.items.map((_, index) => index)))
            }
          >
            {t(allSelected ? 'planUnselectAll' : 'planSelectAll')}
          </button>
          <span className={styles.footerMeta}>
            {t('planSelectedCount', { count: String(selected.size), total: String(step.items.length) })}
          </span>
          <button
            type="button"
            className={styles.footerDone}
            disabled={selected.size === 0}
            onClick={approveSelected}
          >
            {t('planDone')}
          </button>
        </div>
        <div className={styles.footer}>
          <button
            type="button"
            className={styles.footerGhost}
            onClick={() => {
              setDraft(step.items.map((item, index) => `${index + 1}. ${item.text}`).join('\n'))
              setEditing(true)
            }}
          >
            {t('planEdit')}
          </button>
          <button type="button" className={styles.footerGhostDanger} onClick={() => cancelPlan(sessionId, step.id)}>
            {t('planCancel')}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className={styles.card}>
      {head}
      {progressBar}
      {open ? (
        <>
          {collapsedDone > 0 ? (
            <button
              type="button"
              className={styles.summary}
              onClick={() => setExpanded(true)}
              aria-expanded={false}
            >
              <CircleCheckIcon />
              {t('planCollapsedDone', {
                count: String(collapsedDone),
                total: String(step.items.length),
              })}
            </button>
          ) : null}
          {visibleItems.length > 0 ? list(visibleItems) : null}
          {expanded && (running || finished) ? (
            <button type="button" className={styles.summary} onClick={() => setExpanded(false)}>
              {t('planCollapseSteps')}
            </button>
          ) : null}
        </>
      ) : (
        <button
          type="button"
          className={styles.summary}
          onClick={() => setUserOpen(true)}
          aria-expanded={false}
        >
          <CircleCheckIcon />
          {t('planProgress', { done: String(doneCount), total: String(step.items.length) })}
        </button>
      )}
    </div>
  )
})
