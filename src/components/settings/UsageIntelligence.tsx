import clsx from 'clsx'
import { useEffect, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ChartNoAxesColumn,
  RefreshCw,
  Trash2,
} from '../base/lucideMood.js'
import { useTranslate } from '../../i18n/index.js'
import {
  clearUsage,
  formatTokenCount,
  getUsageByDay,
  getUsageByModel,
  getUsageTotals,
  refreshUsageWindow,
  useDailyLimit,
  useUsage,
  useUsageRenewCountdown,
} from '../../services/usage/store.js'
import { useChatStore } from '../../services/chat/store/index.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import settingsStyles from './Settings.module.css'
import { openSettings } from './settingsDialogState.js'
import styles from './UsageIntelligence.module.css'

/* ------------------------------------------------------------------------ */
/* حلقة التقدم الدائرية — نفس تصميم Antigravity/Google AI Studio: مسار خلفي   */
/* خافت ومسار أمامي بلون العلامة، والنسبة المتبقية بالمنتصف.                  */
/* ------------------------------------------------------------------------ */
const RING_RADIUS = 52
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS

const LimitRing = ({ percent, exhausted }: { percent: number; exhausted: boolean }) => {
  const clamped = Math.max(0, Math.min(100, percent))
  // حلقة دائرية دائماً: شريط الحد اليومي يتحرك بسلاسة مع كل توكن.
  const dash = (clamped / 100) * RING_CIRCUMFERENCE
  return (
    <div
      className={styles.ring}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped)}
      aria-label="Daily limit remaining"
    >
      <svg viewBox="0 0 128 128" aria-hidden>
        <circle
          className={styles.ringTrack}
          cx="64"
          cy="64"
          r={RING_RADIUS}
          fill="none"
          strokeWidth="10"
        />
        <circle
          className={clsx(styles.ringValue, exhausted && styles.ringValueExhausted)}
          cx="64"
          cy="64"
          r={RING_RADIUS}
          fill="none"
          strokeWidth="10"
          strokeLinecap="round"
          strokeDasharray={`${dash} ${RING_CIRCUMFERENCE - dash}`}
          transform="rotate(-90 64 64)"
        />
      </svg>
      <div className={styles.ringCenter}>
        <span className={styles.ringPercent}>{clamped > 0 ? Math.round(clamped) : 0}%</span>
      </div>
    </div>
  )
}

export const UsageIntelligence = () => {
  const t = useTranslate()
  const records = useUsage((state) => state.records)
  const sessions = useChatStore((state) => state.sessions)
  const feedback = useUsage((state) => state.feedback)
  const daily = useDailyLimit()
  const [confirming, setConfirming] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const renewCountdown = useUsageRenewCountdown()

  // مزامنة أولية مع الكلاود (وضع الضيف مقبول أيضاً): الحد اليومي من D1.
  useEffect(() => {
    void refreshUsageWindow()
  }, [])

  const onRefresh = async (): Promise<void> => {
    setRefreshing(true)
    try {
      await refreshUsageWindow()
    } finally {
      setRefreshing(false)
    }
  }

  const totals = getUsageTotals(records)
  const byModel = getUsageByModel(records)
  const byDay = getUsageByDay(records, 14)
  const maxDayTokens = Math.max(1, ...byDay.map((day) => day.tokens))
  // تجميع الجلسات: عنوان الجلسة من متجر الشات يجعل الاستهلاك محدداً ومرئياً.
  const sessionRows = Object.values(
    records.reduce<Record<string, { id: string; requests: number; tokens: number; costUsd: number; lastAt: number }>>(
      (map, record) => {
        const row = (map[record.sessionId ?? 'unknown'] ??= {
          id: record.sessionId ?? 'unknown',
          requests: 0,
          tokens: 0,
          costUsd: 0,
          lastAt: 0,
        })
        row.requests += 1
        row.tokens += record.promptTokens + record.completionTokens
        row.costUsd += record.costUsd ?? 0
        row.lastAt = Math.max(row.lastAt, record.at)
        return map
      },
      {}
    )
  )
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, 8)
  const sessionTitle = (id: string): string =>
    sessions.find((session) => session.id === id)?.title ?? t('sessionUntitled')

  const exhausted = daily.synced && daily.percentRemaining <= 0

  return (
    <div className={styles.panel}>
      {/* الرأس: العنوان + زر التحديث اليدوي (مثل صورة المرجع). */}
      <div className={clsx(settingsStyles.row, styles.header)}>
        <div className={settingsStyles.text}>
          <div className={styles.title}>{t('usageTitle')}</div>
        </div>
        <div className={styles.headerActions}>
          <span className={styles.feedbackChip}>
            <ArrowUp size={12} strokeWidth={2} aria-hidden />
            {feedback.up}
          </span>
          <span className={styles.feedbackChip}>
            <ArrowDown size={12} strokeWidth={2} aria-hidden />
            {feedback.down}
          </span>
          <Button
            variant="outlined"
            size="m"
            className={settingsStyles.cellButton}
            onClick={() => void onRefresh()}
            aria-label={t('usageRefresh')}
            title={t('usageRefresh')}
          >
            <span className={clsx(styles.refreshIcon, refreshing && styles.refreshIconSpin)}>
              <RefreshCw size={14} strokeWidth={1.8} />
            </span>
            {t('usageRefresh')}
          </Button>
          <Button
            variant="dangerOutlined"
            size="m"
            className={settingsStyles.cellButton}
            disabled={records.length === 0}
            onClick={() => setConfirming(true)}
          >
            <Trash2 size={14} strokeWidth={1.8} />
            {t('usageClear')}
          </Button>
        </div>
      </div>

      {/* بطاقة الخطة — «Your plan: Gemo Free» بأسلوب Antigravity. */}
      <div className={styles.planCard}>
        <div className={styles.planBody}>
          <div className={styles.planTitle}>{t('usagePlanTitle', { plan: daily.planLabel })}</div>
          <div className={styles.planText}>
            {t('usagePlanBody', { tokens: formatTokenCount(daily.limitTokens) })}
          </div>
        </div>
        {/* v3.8.1 — زر «Upgrade» كان يفتح قسم الحساب ولا فيه أي خطة أو فوترة
            (الخطة الوحيدة free). يظهر فقط عند وجود خطة أعلى فعلاً. */}
        {daily.plan !== 'free' ? (
          <Button
            variant="primary"
            size="m"
            className={styles.planUpgrade}
            onClick={() => openSettings('profile')}
          >
            {t('usageUpgrade')}
          </Button>
        ) : null}
      </div>

      {/* قسم نماذج Gemo — عنوان القسم كما في المرجع. */}
      <div className={styles.modelsSectionTitle}>{t('usageModelsSection')}</div>

      {/* البطاقة الرئيسية: الحد اليومي المتبقي + الحلقة + عدّاد التجدد. */}
      <div className={clsx(styles.limitCard, exhausted && styles.limitCardExhausted)}>
        <div className={styles.limitBody}>
          <div className={styles.limitTitle}>{t('usageDailyLimitRemaining')}</div>
          <div className={styles.limitText}>
            {exhausted
              ? t('usageLimitExhausted', { time: renewCountdown })
              : t('usageLimitOk', {
                  tokens: formatTokenCount(daily.remainingTokens),
                  time: renewCountdown,
                })}
          </div>
          <div className={styles.limitMeta}>
            {formatTokenCount(daily.usedTokens)} / {formatTokenCount(daily.limitTokens)}{' '}
            {t('usageLimitTokensUsed')}
          </div>
          {/* «Renews in 7h 12m» — عدّ تنازلي حي حتى منتصف الليل UTC كما في المرجع. */}
          <div className={styles.limitRenew}>{t('accountUsageRenew', { time: renewCountdown })}</div>
        </div>
        <LimitRing percent={daily.percentRemaining} exhausted={exhausted} />
      </div>
      <div className={styles.limitFootnote}>{t('usageSyncedNote')}</div>

      {/* الإحصاءات المحلية الصادقة — كما هي، بترقيم أنظف. */}
      <div className={styles.summaryCard}>
        <div className={styles.summaryCell}>
          <div className={styles.summaryValue}>{String(totals.requests)}</div>
          <div className={styles.summaryLabel}>{t('usageRequests')}</div>
        </div>
        <div className={styles.summaryCell}>
          <div className={styles.summaryValue}>{formatTokenCount(totals.promptTokens)}</div>
          <div className={styles.summaryLabel}>{t('usagePromptTokens')}</div>
        </div>
        <div className={styles.summaryCell}>
          <div className={styles.summaryValue}>{formatTokenCount(totals.completionTokens)}</div>
          <div className={styles.summaryLabel}>{t('usageCompletionTokens')}</div>
        </div>
        <div className={styles.summaryCell}>
          <div className={clsx(styles.summaryValue, !totals.costKnown && styles.summaryValueMuted)}>
            {formatCost(totals.costUsd, totals.costKnown)}
          </div>
          <div className={styles.summaryLabel}>
            {totals.costKnown ? t('usageCost') : t('usageCostUnknown')}
          </div>
        </div>
      </div>

      <div className={styles.block}>
        <div className={styles.blockTitle}>{t('usageTrend14Days')}</div>
        <div className={styles.chart} role="img" aria-label={t('usageTrend14Days')}>
          {byDay.map((day, index) => (
            <div
              key={day.day}
              className={styles.chartCol}
              title={`${day.day}: ${formatTokenCount(day.tokens)}`}
            >
              <div
                className={clsx(
                  styles.chartBar,
                  day.tokens === 0 && styles.chartBarEmpty,
                  index === byDay.length - 1 && styles.chartBarToday
                )}
                style={{ height: `${Math.max(3, (day.tokens / maxDayTokens) * 100)}%` }}
              />
              <span className={styles.chartDay}>{new Date(day.label).getDate()}</span>
            </div>
          ))}
        </div>
      </div>

      <div className={styles.block}>
        <div className={styles.blockTitle}>{t('usageByModel')}</div>
        {byModel.length === 0 ? (
          <div className={styles.empty}>{t('usageEmpty')}</div>
        ) : (
          <ByModelList models={byModel} />
        )}
      </div>

      <div className={styles.block}>
        <div className={styles.blockTitle}>{t('usageRecentTitle')}</div>
        {records.length === 0 ? (
          <div className={styles.empty}>{t('usageEmpty')}</div>
        ) : (
          <div className={styles.recentTable}>
            {records.slice(0, 8).map((record) => (
              <div key={record.id} className={styles.recentRow}>
                <span className={styles.recentModel}>{record.model}</span>
                <span className={styles.recentTokens}>
                  {t('usageTokensInOut', {
                    input: formatTokenCount(record.promptTokens),
                    output: formatTokenCount(record.completionTokens),
                  })}
                </span>
                <span className={styles.recentCost}>
                  {formatCost(record.costUsd, record.costUsd !== null)}
                </span>
                <span className={styles.recentTime}>
                  {new Date(record.at).toLocaleString(undefined, {
                    month: '2-digit',
                    day: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {sessionRows.length > 0 ? (
        <div className={clsx(settingsStyles.cell, styles.sessionBlock)}>
          <div className={styles.subtitle}>{t('usageSessionsTitle')}</div>
          <div className={styles.sessionRows}>
            {sessionRows.map((row) => (
              <div key={row.id} className={styles.sessionRow}>
                <span className={styles.sessionTitle}>{sessionTitle(row.id)}</span>
                <span className={styles.sessionMeta}>
                  {formatTokenCount(row.tokens)} · {row.requests} {t('usageSessionRequests')} ·{' '}
                  {formatCost(row.costUsd, row.costUsd > 0)}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className={styles.footer}>
        <ChartNoAxesColumn size={14} strokeWidth={1.8} aria-hidden />
        <span>{t('usageFooterNote')}</span>
      </div>

      {confirming ? (
        <Modal
          title={t('usageClearConfirmTitle')}
          className={styles.confirmDialog}
          onClose={() => setConfirming(false)}
          footer={
            <>
              <Button variant="outlined" size="m" autoFocus onClick={() => setConfirming(false)}>
                {t('cancel')}
              </Button>
              <Button
                variant="danger"
                size="m"
                onClick={() => {
                  clearUsage()
                  setConfirming(false)
                }}
              >
                {t('usageClear')}
              </Button>
            </>
          }
        >
          {t('usageClearConfirmDescription')}
        </Modal>
      ) : null}
    </div>
  )
}

const formatCost = (cost: number | null, known: boolean): string => {
  if (cost === null || !known) {
    return '—'
  }
  if (cost >= 0.01) {
    return `$${cost.toFixed(2)}`
  }
  if (cost >= 0.000001) {
    return `$${cost.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')}`
  }
  return '$0'
}

const MODEL_PREVIEW_COUNT = 5
const TICK_COUNT = 24

const ConsumptionMeter = ({ percent, rank, ariaLabel }: { percent: number; rank: number; ariaLabel: string }) => {
  const filled = Math.max(1, Math.round((Math.min(100, Math.max(0, percent)) / 100) * TICK_COUNT))
  return (
    <div
      className={styles.meter}
      role="meter"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(percent)}
      aria-label={ariaLabel}
    >
      {Array.from({ length: TICK_COUNT }, (_, index) => (
        <i
          key={index}
          className={clsx(styles.tick, index < filled && styles.tickOn)}
          style={{ animationDelay: `${(rank * 90 + index * 18)}ms` }}
          aria-hidden
        />
      ))}
      <span className={styles.meterValue}>{Math.round(percent)}%</span>
    </div>
  )
}

const ByModelList = ({ models }: { models: ReturnType<typeof getUsageByModel> }) => {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const totalTokens = Math.max(
    1,
    models.reduce((sum, model) => sum + model.tokens, 0)
  )
  const visible = expanded ? models : models.slice(0, MODEL_PREVIEW_COUNT)
  return (
    <div className={styles.modelList}>
      {visible.map((model, index) => {
        const percent = (model.tokens / totalTokens) * 100
        return (
          <div key={model.model} className={styles.modelRow}>
            <div className={styles.modelInfo}>
              <div className={styles.modelName}>
                {model.model}
                <span className={styles.modelProvider}>{model.providerName}</span>
              </div>
              <div className={styles.modelShare}>{t('usageConsumption')}</div>
            </div>
            <ConsumptionMeter percent={percent} rank={index} ariaLabel={t('usageShareHint')} />
          </div>
        )
      })}
      {models.length > MODEL_PREVIEW_COUNT ? (
        <button
          type="button"
          className={styles.modelMore}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded
            ? t('usageByModelCollapse')
            : t('usageByModelExpand', { count: models.length })}
        </button>
      ) : null}
    </div>
  )
}
