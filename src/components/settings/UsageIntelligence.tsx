import clsx from 'clsx'
import { ArrowDown, ArrowUp, ChartNoAxesColumn, Trash2 } from '../base/lucideMood.js'
import { useTranslate } from '../../i18n/index.js'
import {
  clearUsage,
  getUsageByDay,
  getUsageByModel,
  getUsageTotals,
  useUsage,
} from '../../services/usage/store.js'
import { imageQuotaView, refreshImageQuota, useImageQuota, useImageQuotaCountdown } from '../../services/chat/imageQuota.js'
import { useChatStore } from '../../services/chat/store/index.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { useEffect, useState } from 'react'
import settingsStyles from './Settings.module.css'
import styles from './UsageIntelligence.module.css'

const formatTokens = (tokens: number): string => {
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1)}M`
  }
  if (tokens >= 1000) {
    return `${(tokens / 1000).toFixed(1)}K`
  }
  return String(tokens)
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

export const UsageIntelligence = () => {
  const t = useTranslate()
  const records = useUsage((state) => state.records)
  const sessions = useChatStore((state) => state.sessions)
  const feedback = useUsage((state) => state.feedback)
  const imageQuota = useImageQuota(imageQuotaView)
  // v0.7.1 — العدّ التنازلي الحي حتى تجدد حصة الصور (resetsInSeconds من السيرفر)
  const quotaCountdown = useImageQuotaCountdown()
  const [confirming, setConfirming] = useState(false)
  // P0.6 — حصة الصور من السيرفر (D1) عند فتح صفحة الاستخدام
  useEffect(() => {
    void refreshImageQuota()
  }, [])
  const totals = getUsageTotals(records)
  const byModel = getUsageByModel(records)
  const byDay = getUsageByDay(records, 14)
  const maxDayTokens = Math.max(1, ...byDay.map((day) => day.tokens))
  // الجولة 7 — تفصيل الجلسات: تجميع السجلات حسب الجلسة (الأحدث استهلاكاً أولاً) مع
  // عنوان الجلسة من متجر الشات — يجعل استهلاك "مليون توكن في 5 ساعات" مرئياً ومحدداً
  const sessionRows = Object.values(
    records.reduce<Record<string, { id: string; requests: number; tokens: number; costUsd: number; lastAt: number }>>(
      (map, record) => {
        const row = (map[record.sessionId ?? "unknown"] ??= {
          id: record.sessionId ?? "unknown",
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

  return (
    <div className={styles.panel}>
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

      {}
      <div className={styles.summaryCard}>
        <div className={styles.summaryCell}>
          <div className={styles.summaryValue}>{String(totals.requests)}</div>
          <div className={styles.summaryLabel}>{t('usageRequests')}</div>
        </div>
        <div className={styles.summaryCell}>
          <div className={styles.summaryValue}>{formatTokens(totals.promptTokens)}</div>
          <div className={styles.summaryLabel}>{t('usagePromptTokens')}</div>
        </div>
        <div className={styles.summaryCell}>
          <div className={styles.summaryValue}>{formatTokens(totals.completionTokens)}</div>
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

      {}
      <div className={styles.block}>
        <div className={styles.blockTitle}>{t('usageImagesToday')}</div>
        <div
          className={styles.imageQuotaRow}
          role="meter"
          aria-valuemin={0}
          aria-valuemax={imageQuota.limit}
          aria-valuenow={imageQuota.used}
          aria-label={t('usageImagesTodayMeter', { used: imageQuota.used, limit: imageQuota.limit })}
        >
          <span className={styles.imageQuotaTicks} aria-hidden>
            {Array.from({ length: imageQuota.limit }, (_, index) => (
              <i
                key={index}
                className={clsx(styles.tick, index < imageQuota.used && styles.tickOn)}
                style={{ animationDelay: `${index * 60}ms` }}
              />
            ))}
          </span>
          <span className={styles.imageQuotaValue}>
            {t('accountImageUsageMeter', { used: imageQuota.used, limit: imageQuota.limit })}
          </span>
        </div>
        {/* v0.7.1 — «Renews in 4h 12m»: الوقت المتبقي لإعادة تعيين حصة الصور */}
        <div className={styles.imageQuotaRenew}>{t('accountImageUsageRenew', { time: quotaCountdown })}</div>
      </div>

      <div className={styles.block}>
        <div className={styles.blockTitle}>{t('usageTrend14Days')}</div>
        <div className={styles.chart} role="img" aria-label={t('usageTrend14Days')}>
          {byDay.map((day, index) => (
            <div
              key={day.day}
              className={styles.chartCol}
              title={`${day.day}: ${formatTokens(day.tokens)}`}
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
                    input: formatTokens(record.promptTokens),
                    output: formatTokens(record.completionTokens),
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
                  {formatTokens(row.tokens)} · {row.requests} {t('usageSessionRequests')} ·{' '}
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
