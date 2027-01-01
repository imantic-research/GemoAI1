import clsx from 'clsx'
import { useEffect, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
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
import { openSettings } from './settingsDialogState.js'
import styles from './UsageIntelligence.module.css'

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

export const UsageIntelligence = () => {
  const t = useTranslate()
  const records = useUsage((state) => state.records)
  const sessions = useChatStore((state) => state.sessions)
  const feedback = useUsage((state) => state.feedback)
  const daily = useDailyLimit()
  const [confirming, setConfirming] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const renewCountdown = useUsageRenewCountdown()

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

  const sessionRows = Object.values(
    records.reduce<Record<string, { id: string; requests: number; tokens: number; costUsd: number; lastAt: number }>>(
      (map, record) => {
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
      },
      {}
    )
  )
    .sort((a, b) => b.tokens - a.tokens)
    .slice(0, 6)

  const sessionTitle = (id: string): string =>
    sessions.find((session) => session.id === id)?.title ?? t('sessionUntitled')

  const exhausted = daily.synced && daily.percentRemaining <= 0
  const usedPercent = Math.max(0, Math.min(100, 100 - daily.percentRemaining))

  return (
    <div className={styles.panel}>
      <header className={styles.header}>
        <div className={styles.headerCopy}>
          <h2 className={styles.title}>{t('usageTitle')}</h2>
          <p className={styles.subtitle}>{t('usageFooterNote')}</p>
        </div>
        <div className={styles.headerActions}>
          <div className={styles.feedbackGroup} aria-label="Response feedback">
            <span className={styles.feedbackItem}>
              <ArrowUp size={12} strokeWidth={2.2} aria-hidden />
              {feedback.up}
            </span>
            <span className={styles.feedbackDivider} aria-hidden />
            <span className={styles.feedbackItem}>
              <ArrowDown size={12} strokeWidth={2.2} aria-hidden />
              {feedback.down}
            </span>
          </div>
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

      {/* Plan & daily quota — serene ChatGPT-style horizontal meter card */}
      <section className={clsx(styles.card, styles.quotaCard, exhausted && styles.quotaCardExhausted)}>
        <div className={styles.quotaTop}>
          <div className={styles.quotaHeading}>
            <div className={styles.planLine}>
              <span className={styles.planTitle}>{t('usagePlanTitle', { plan: daily.planLabel })}</span>
            </div>
            <div className={styles.quotaSub}>
              {t('usagePlanBody', { tokens: formatTokenCount(daily.limitTokens) })}
            </div>
          </div>
          {daily.plan !== 'free' ? (
            <Button variant="primary" size="s" onClick={() => openSettings('profile')}>
              {t('usageUpgrade')}
            </Button>
          ) : null}
        </div>

        <div className={styles.meterSection}>
          <div className={styles.meterHeader}>
            <span className={styles.meterLabel}>{t('usageDailyLimitRemaining')}</span>
            <span className={styles.meterStats}>
              {Math.round(Math.max(0, Math.min(100, daily.percentRemaining)))}%
            </span>
          </div>
          <div
            className={styles.progressTrack}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(Math.max(0, Math.min(100, daily.percentRemaining)))}
            aria-label={t('usageDailyLimitRemaining')}
          >
            <div
              className={clsx(styles.progressFill, exhausted && styles.progressFillExhausted)}
              style={{ width: `${usedPercent}%` }}
            />
          </div>
          <div className={styles.meterMeta}>
            <span>
              {formatTokenCount(daily.usedTokens)} / {formatTokenCount(daily.limitTokens)}{' '}
              {t('usageLimitTokensUsed')}
            </span>
            <span className={styles.renewLabel}>
              {t('accountUsageRenew', { time: renewCountdown })}
            </span>
          </div>
        </div>
        <div className={styles.quotaFoot}>{t('usageSyncedNote')}</div>
      </section>

      {/* Clean 4-column metric strip */}
      <section className={styles.metricsGrid} aria-label={t('usageTitle')}>
        <div className={styles.metricCard}>
          <span className={styles.metricLabel}>{t('usageRequests')}</span>
          <span className={styles.metricValue}>{String(totals.requests)}</span>
        </div>
        <div className={styles.metricCard}>
          <span className={styles.metricLabel}>{t('usagePromptTokens')}</span>
          <span className={styles.metricValue}>{formatTokenCount(totals.promptTokens)}</span>
        </div>
        <div className={styles.metricCard}>
          <span className={styles.metricLabel}>{t('usageCompletionTokens')}</span>
          <span className={styles.metricValue}>{formatTokenCount(totals.completionTokens)}</span>
        </div>
        <div className={styles.metricCard}>
          <span className={styles.metricLabel}>
            {totals.costKnown ? t('usageCost') : t('usageCostUnknown')}
          </span>
          <span className={clsx(styles.metricValue, !totals.costKnown && styles.metricValueMuted)}>
            {formatCost(totals.costUsd, totals.costKnown)}
          </span>
        </div>
      </section>

      {/* 14-day activity card */}
      <section className={styles.section}>
        <div className={styles.sectionTitle}>{t('usageTrend14Days')}</div>
        <div className={clsx(styles.card, styles.chartCard)}>
          <div className={styles.chart} role="img" aria-label={t('usageTrend14Days')}>
            {byDay.map((day, index) => (
              <div
                key={day.day}
                className={styles.chartCol}
                title={`${day.day}: ${formatTokenCount(day.tokens)}`}
              >
                <div className={styles.chartBarWrap}>
                  <div
                    className={clsx(
                      styles.chartBar,
                      day.tokens === 0 && styles.chartBarEmpty,
                      index === byDay.length - 1 && styles.chartBarToday
                    )}
                    style={{ height: `${day.tokens === 0 ? 4 : Math.max(8, (day.tokens / maxDayTokens) * 100)}%` }}
                  />
                </div>
                <span className={clsx(styles.chartDay, index === byDay.length - 1 && styles.chartDayToday)}>
                  {new Date(day.label).getDate()}
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Usage by model */}
      <section className={styles.section}>
        <div className={styles.sectionTitle}>{t('usageByModel')}</div>
        <div className={styles.card}>
          {byModel.length === 0 ? (
            <div className={styles.empty}>{t('usageEmpty')}</div>
          ) : (
            <ByModelList models={byModel} />
          )}
        </div>
      </section>

      {/* Recent requests */}
      <section className={styles.section}>
        <div className={styles.sectionTitle}>{t('usageRecentTitle')}</div>
        <div className={styles.card}>
          {records.length === 0 ? (
            <div className={styles.empty}>{t('usageEmpty')}</div>
          ) : (
            <div className={styles.rows}>
              {records.slice(0, 8).map((record) => (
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
          )}
        </div>
      </section>

      {/* Top sessions */}
      {sessionRows.length > 0 ? (
        <section className={styles.section}>
          <div className={styles.sectionTitle}>{t('usageSessionsTitle')}</div>
          <div className={styles.card}>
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

const ByModelList = ({ models }: { models: ReturnType<typeof getUsageByModel> }) => {
  const t = useTranslate()
  const [expanded, setExpanded] = useState(false)
  const totalTokens = Math.max(
    1,
    models.reduce((sum, model) => sum + model.tokens, 0)
  )
  const visible = expanded ? models : models.slice(0, MODEL_PREVIEW_COUNT)

  return (
    <div className={styles.rows}>
      {visible.map((model) => {
        const percent = Math.round((model.tokens / totalTokens) * 100)
        return (
          <div key={model.model} className={styles.modelRow}>
            <div className={styles.modelTop}>
              <div className={styles.modelIdentity}>
                <span className={styles.modelName}>{model.model}</span>
                {model.providerName ? (
                  <span className={styles.modelProvider}>{model.providerName}</span>
                ) : null}
              </div>
              <span className={styles.modelShare}>
                {formatTokenCount(model.tokens)} · {percent}%
              </span>
            </div>
            <div className={styles.modelTrack} aria-hidden>
              <div className={styles.modelFill} style={{ width: `${Math.max(2, percent)}%` }} />
            </div>
          </div>
        )
      })}
      {models.length > MODEL_PREVIEW_COUNT ? (
        <button
          type="button"
          className={styles.expandBtn}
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
