import clsx from 'clsx'
import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, RefreshCw, Trash2 } from 'lucide-react'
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
import { openSettings } from './settingsDialogState.js'
import styles from './UsageIntelligence.module.css'

const SEGMENT_COLORS = ['#2f80ed', '#10b981', '#d97706', '#8b7cf6', '#64748b'] as const
const ALERT_THRESHOLD_PCT = 80
const CHART_DAYS = 30

export type UsagePreviewModel = {
  model: string
  providerName?: string
  value: number
  percent: number
}

export type UsagePreviewDay = {
  dateLabel: string
  value: number
  state: 'past' | 'today' | 'projected'
}

export type UsagePreviewData = {
  used: number
  limit: number
  unitLabel: string
  remainingText: string
  resetLabel: string
  projected: number
  alertThresholdPct: number
  paceWarning?: string
  primaryActionLabel?: string
  secondaryActionLabel?: string
  models: UsagePreviewModel[]
  dailySeries: UsagePreviewDay[]
  todayValue: number
  evenPace: number
  rangeStart: string
  rangeEnd: string
  footnote: string
}

const formatCost = (cost: number | null, known: boolean): string => {
  if (cost === null || !known) return '—'
  if (cost >= 0.01) return `$${cost.toFixed(2)}`
  if (cost >= 0.000001) return `$${cost.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')}`
  return '$0'
}

const formatShortDate = (timestamp: number): string =>
  new Date(timestamp).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })

const formatNumber = (value: number): string => Math.round(value).toLocaleString('en-US')

export const UsageIntelligence = ({ previewData }: { previewData?: UsagePreviewData } = {}) => {
  const t = useTranslate()
  const records = useUsage((state) => state.records)
  const sessions = useChatStore((state) => state.sessions)
  const daily = useDailyLimit()
  const [confirming, setConfirming] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const renewCountdown = useUsageRenewCountdown()

  useEffect(() => {
    if (!previewData) {
      void refreshUsageWindow()
    }
  }, [previewData])

  const onRefresh = async (): Promise<void> => {
    if (previewData) return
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

  const sessionRows = useMemo(
    () =>
      Object.values(
        records.reduce<
          Record<string, { id: string; requests: number; tokens: number; costUsd: number; lastAt: number }>
        >((map, record) => {
          const key = record.sessionId ?? 'unknown'
          const row = (map[key] ??= {
            id: key,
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
        }, {})
      )
        .sort((a, b) => b.tokens - a.tokens)
        .slice(0, 6),
    [records]
  )

  const sessionTitle = (id: string): string =>
    sessions.find((session) => session.id === id)?.title ?? t('sessionUntitled')

  // Compute live dashboard metrics from real store state (or use previewData in DesignHarness).
  const dashboard = useMemo(() => {
    if (previewData) {
      const totalUsedPct = Math.min(100, Math.max(0, (previewData.used / Math.max(1, previewData.limit)) * 100))
      const barMax = Math.max(1, ...previewData.dailySeries.map((d) => d.value), previewData.evenPace)
      return {
        usedDisplay: formatNumber(previewData.used),
        limitDisplay: formatNumber(previewData.limit),
        unitLabel: previewData.unitLabel,
        remainingText: previewData.remainingText,
        resetLabel: previewData.resetLabel,
        projectedDisplay: formatNumber(previewData.projected),
        alertThresholdPct: previewData.alertThresholdPct,
        paceWarning: previewData.paceWarning ?? null,
        primaryActionLabel: previewData.primaryActionLabel ?? null,
        secondaryActionLabel: previewData.secondaryActionLabel ?? null,
        models: previewData.models.slice(0, 4).map((m, idx) => ({
          model: m.model,
          valueDisplay: formatNumber(m.value),
          percent: m.percent,
          shareWidth: (m.value / Math.max(1, previewData.limit)) * 100,
          color: SEGMENT_COLORS[idx % SEGMENT_COLORS.length],
        })),
        totalUsedPct,
        dailySeries: previewData.dailySeries,
        barMax,
        evenPace: previewData.evenPace,
        evenPaceDisplay: formatNumber(previewData.evenPace),
        todayDisplay: formatNumber(previewData.todayValue),
        rangeStart: previewData.rangeStart,
        rangeEnd: previewData.rangeEnd,
        footnote: previewData.footnote,
        isPreview: true,
      }
    }

    const limitTokens = Math.max(1, daily.limitTokens)
    const usedTokens = daily.synced && daily.usedTokens > 0 ? daily.usedTokens : totals.totalTokens
    const remainingTokens = Math.max(0, limitTokens - usedTokens)
    const totalUsedPct = Math.min(100, Math.max(0, (usedTokens / limitTokens) * 100))

    // Aggregate top 3 models + Other so legend stays balanced 2x2 like the reference layout.
    const modelTotal = Math.max(
      1,
      byModel.reduce((sum, item) => sum + item.tokens, 0)
    )
    const topModels = byModel.slice(0, 3)
    const restTokens = byModel.slice(3).reduce((sum, item) => sum + item.tokens, 0)
    const displayModels = [
      ...topModels.map((item) => ({
        model: item.model,
        value: item.tokens,
        percent: Math.round((item.tokens / modelTotal) * 100),
      })),
      ...(restTokens > 0
        ? [
            {
              model: 'Other models',
              value: restTokens,
              percent: Math.max(1, Math.round((restTokens / modelTotal) * 100)),
            },
          ]
        : []),
    ]

    // 7-day rolling average for projection & pace forecast.
    const recentDays = byDay.slice(-7)
    const recentSum = recentDays.reduce((sum, d) => sum + d.tokens, 0)
    const elapsedDays = Math.max(1, recentDays.filter((d) => d.tokens > 0).length || recentDays.length)
    const avgDaily = recentSum / elapsedDays
    const todayTokens = byDay[byDay.length - 1]?.tokens ?? 0
    const evenPace = Math.round(limitTokens / CHART_DAYS)
    const projected = Math.round(usedTokens + avgDaily * Math.max(0, CHART_DAYS - 14))

    const dailySeries: UsagePreviewDay[] = [
      ...byDay.map((d, idx) => ({
        dateLabel: formatShortDate(d.label),
        value: d.tokens,
        state: (idx === byDay.length - 1 ? 'today' : 'past') as 'past' | 'today',
      })),
      ...Array.from({ length: Math.max(0, CHART_DAYS - byDay.length) }, (_, idx) => {
        const ts = Date.now() + (idx + 1) * 86_400_000
        return {
          dateLabel: formatShortDate(ts),
          value: avgDaily > 0 ? Math.min(evenPace, Math.round(avgDaily)) : evenPace,
          state: 'projected' as const,
        }
      }),
    ]

    const barMax = Math.max(1, ...dailySeries.map((d) => d.value), evenPace)
    const rangeStart = formatShortDate(byDay[0]?.label ?? Date.now() - 13 * 86_400_000)
    const rangeEnd = formatShortDate(Date.now() + (CHART_DAYS - byDay.length) * 86_400_000)

    const paceWarning =
      avgDaily > evenPace * 1.1 && usedTokens > 0
        ? `At this pace you'll reach your limit before it resets in ${renewCountdown}.`
        : usedTokens >= limitTokens * (ALERT_THRESHOLD_PCT / 100)
          ? `You've used ${Math.round(totalUsedPct)}% of your current allowance.`
          : null

    return {
      usedDisplay: formatTokenCount(usedTokens),
      limitDisplay: formatTokenCount(limitTokens),
      unitLabel: 'included tokens',
      remainingText: `${formatTokenCount(remainingTokens)} left`,
      resetLabel: `resets in ${renewCountdown}`,
      projectedDisplay: formatTokenCount(projected),
      alertThresholdPct: ALERT_THRESHOLD_PCT,
      paceWarning,
      primaryActionLabel: null,
      secondaryActionLabel: null,
      models: displayModels.map((m, idx) => ({
        model: m.model,
        valueDisplay: formatTokenCount(m.value),
        percent: m.percent,
        shareWidth: (m.value / limitTokens) * 100,
        color: SEGMENT_COLORS[idx % SEGMENT_COLORS.length],
      })),
      totalUsedPct,
      dailySeries,
      barMax,
      evenPace,
      evenPaceDisplay: formatTokenCount(evenPace),
      todayDisplay: formatTokenCount(todayTokens),
      rangeStart,
      rangeEnd,
      footnote: `${rangeStart} – ${rangeEnd}. Projections use your last 7 days.`,
      isPreview: false,
    }
  }, [byDay, byModel, daily.limitTokens, daily.synced, daily.usedTokens, previewData, renewCountdown, totals.totalTokens])

  const evenPaceLineBottomPct = Math.min(88, Math.max(12, (dashboard.evenPace / dashboard.barMax) * 100))

  return (
    <div className={styles.panel}>
      {!dashboard.isPreview ? (
        <header className={styles.pageHeader}>
          <div className={styles.pageHeaderCopy}>
            <h2 className={styles.title}>{t('usageTitle')}</h2>
            <p className={styles.subtitle}>{t('usageFooterNote')}</p>
          </div>
          <div className={styles.headerActions}>
            <Button
              variant="outlined"
              size="s"
              className={styles.actionBtn}
              onClick={() => void onRefresh()}
              aria-label={t('usageRefresh')}
              title={t('usageRefresh')}
            >
              <span className={clsx(styles.refreshIcon, refreshing && styles.refreshIconSpin)}>
                <RefreshCw size={13} strokeWidth={1.9} />
              </span>
              <span>{t('usageRefresh')}</span>
            </Button>
            <Button
              variant="dangerOutlined"
              size="s"
              className={styles.actionBtn}
              disabled={records.length === 0}
              onClick={() => setConfirming(true)}
            >
              <Trash2 size={13} strokeWidth={1.9} />
              <span>{t('usageClear')}</span>
            </Button>
          </div>
        </header>
      ) : null}

      {/* Main Usage Overview Card — exact reference architecture */}
      <section className={styles.dashboardCard} aria-label={t('usageTitle')}>
        <div className={styles.summaryTop}>
          <div className={styles.summaryPrimary}>
            <span className={styles.heroCount}>{dashboard.usedDisplay}</span>
            <span className={styles.heroOf}>
              of {dashboard.limitDisplay} {dashboard.unitLabel}
            </span>
          </div>
          <div className={styles.summaryRight}>
            {dashboard.remainingText} · {dashboard.resetLabel}
          </div>
        </div>

        {/* Multi-segment horizontal rounded progress bar + vertical alert threshold tick */}
        <div className={styles.segmentTrackWrap}>
          <div
            className={styles.segmentTrack}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(dashboard.totalUsedPct)}
            aria-label={t('usageDailyLimitRemaining')}
          >
            {dashboard.models.length > 0 ? (
              dashboard.models.map((seg) => (
                <div
                  key={seg.model}
                  className={styles.segmentFill}
                  style={{
                    width: `${Math.max(1.2, seg.shareWidth)}%`,
                    backgroundColor: seg.color,
                  }}
                  title={`${seg.model}: ${seg.valueDisplay} (${seg.percent}%)`}
                />
              ))
            ) : dashboard.totalUsedPct > 0 ? (
              <div
                className={styles.segmentFill}
                style={{
                  width: `${Math.max(2, dashboard.totalUsedPct)}%`,
                  backgroundColor: SEGMENT_COLORS[0],
                }}
              />
            ) : null}
          </div>
          <span
            className={styles.thresholdTick}
            style={{ left: `${dashboard.alertThresholdPct}%` }}
            aria-hidden
            title={`Alert at ${dashboard.alertThresholdPct}%`}
          />
        </div>

        {/* 2-column model breakdown legend */}
        {dashboard.models.length > 0 ? (
          <div className={styles.legendGrid}>
            {dashboard.models.map((item) => (
              <div key={item.model} className={styles.legendItem}>
                <span className={styles.legendLeft}>
                  <span
                    className={styles.legendDot}
                    style={{ backgroundColor: item.color }}
                    aria-hidden
                  />
                  <span className={styles.legendModel}>{item.model}</span>
                </span>
                <span className={styles.legendStats}>
                  <span className={styles.legendValue}>{item.valueDisplay}</span>
                  <span className={styles.legendPercent}>{item.percent}%</span>
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div className={styles.emptyLegend}>{t('usageEmpty')}</div>
        )}

        {/* Projected & Alert threshold meta row */}
        <div className={styles.metaRow}>
          <span className={styles.metaItem}>
            <span className={styles.metaDot} aria-hidden />
            Projected {dashboard.projectedDisplay}
          </span>
          <span className={styles.metaItem}>
            <span className={styles.metaPipe} aria-hidden />
            Alert at {dashboard.alertThresholdPct}%
          </span>
        </div>

        {/* Pace alert strip */}
        {dashboard.paceWarning ? (
          <div className={styles.alertRow}>
            <div className={styles.alertLeft}>
              <AlertTriangle size={16} strokeWidth={1.9} className={styles.alertIcon} aria-hidden />
              <span className={styles.alertText}>{dashboard.paceWarning}</span>
            </div>
            <div className={styles.alertActions}>
              {dashboard.isPreview && dashboard.primaryActionLabel ? (
                <button type="button" className={styles.alertPrimaryBtn}>
                  {dashboard.primaryActionLabel}
                </button>
              ) : null}
              {daily.plan !== 'free' ? (
                <Button variant="primary" size="s" onClick={() => openSettings('profile')}>
                  {t('usageUpgrade')}
                </Button>
              ) : null}
              {dashboard.isPreview && dashboard.secondaryActionLabel ? (
                <button type="button" className={styles.alertSecondaryBtn}>
                  {dashboard.secondaryActionLabel}
                </button>
              ) : null}
            </div>
          </div>
        ) : daily.plan !== 'free' ? (
          <div className={styles.alertRow}>
            <span className={styles.alertText}>{t('usagePlanBody', { tokens: dashboard.limitDisplay })}</span>
            <Button variant="primary" size="s" onClick={() => openSettings('profile')}>
              {t('usageUpgrade')}
            </Button>
          </div>
        ) : null}

        <div className={styles.sectionDivider} />

        {/* Daily usage vertical bar chart */}
        <div className={styles.dailySection}>
          <div className={styles.dailyHeader}>
            <span className={styles.dailyTitle}>Daily usage</span>
            <span className={styles.dailyToday}>
              Today, {dashboard.todayDisplay} {dashboard.isPreview ? 'credits' : 'tokens'} so far
            </span>
          </div>

          <div className={styles.chartArea} role="img" aria-label="Daily usage chart">
            <div
              className={styles.paceLine}
              style={{ bottom: `${evenPaceLineBottomPct}%` }}
              aria-hidden
            />
            <div className={styles.barsRow}>
              {dashboard.dailySeries.map((bar, index) => {
                const heightPct =
                  bar.value <= 0
                    ? 6
                    : Math.min(100, Math.max(8, (bar.value / dashboard.barMax) * 100))
                return (
                  <div
                    key={`${bar.dateLabel}-${index}`}
                    className={styles.barSlot}
                    title={`${bar.dateLabel}: ${formatNumber(bar.value)}`}
                  >
                    <div
                      className={clsx(
                        styles.bar,
                        bar.state === 'today' && styles.barToday,
                        bar.state === 'projected' && styles.barProjected,
                        bar.value <= 0 && styles.barEmpty
                      )}
                      style={{ height: `${heightPct}%` }}
                    />
                  </div>
                )
              })}
            </div>
          </div>

          <div className={styles.chartAxis}>
            <span>{dashboard.rangeStart}</span>
            <span className={styles.axisLegend}>
              <span className={styles.axisDash} aria-hidden />
              Even pace, {dashboard.evenPaceDisplay} a day
            </span>
            <span>{dashboard.rangeEnd}</span>
          </div>
        </div>
      </section>

      <p className={styles.footnote}>{dashboard.footnote}</p>

      {/* Secondary live breakdowns (only on real Settings → Usage page, keeping preview exact to Image 5) */}
      {!dashboard.isPreview && (totals.requests > 0 || sessionRows.length > 0) ? (
        <section className={styles.detailsGrid}>
          <div className={styles.detailCard}>
            <div className={styles.detailCardHead}>
              <span className={styles.detailCardTitle}>{t('usageRecentTitle')}</span>
              <span className={styles.detailCardMeta}>
                {totals.requests} {t('usageRequests').toLowerCase()}
                {totals.costKnown && totals.costUsd > 0 ? ` · ${formatCost(totals.costUsd, true)}` : ''}
              </span>
            </div>
            <div className={styles.rows}>
              {records.slice(0, 6).map((record) => (
                <div key={record.id} className={styles.recentRow}>
                  <div className={styles.recentMain}>
                    <span className={styles.recentModel}>{record.model}</span>
                    <span className={styles.recentTime}>
                      {new Date(record.at).toLocaleString(undefined, {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                  </div>
                  <div className={styles.recentRight}>
                    <span className={styles.recentTokens}>
                      {t('usageTokensInOut', {
                        input: formatTokenCount(record.promptTokens),
                        output: formatTokenCount(record.completionTokens),
                      })}
                    </span>
                    <span className={styles.recentCost}>
                      {formatCost(record.costUsd, record.costUsd !== null)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {sessionRows.length > 0 ? (
            <div className={styles.detailCard}>
              <div className={styles.detailCardHead}>
                <span className={styles.detailCardTitle}>{t('usageSessionsTitle')}</span>
              </div>
              <div className={styles.rows}>
                {sessionRows.map((row) => (
                  <div key={row.id} className={styles.sessionRow}>
                    <span className={styles.sessionTitle}>{sessionTitle(row.id)}</span>
                    <span className={styles.sessionMeta}>
                      {formatTokenCount(row.tokens)} · {row.requests} {t('usageSessionRequests')}
                      {row.costUsd > 0 ? ` · ${formatCost(row.costUsd, true)}` : ''}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </section>
      ) : null}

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
