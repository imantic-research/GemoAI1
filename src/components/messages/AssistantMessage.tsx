import {
  continueReply,
  hasResumableTask,
  regenerateReply,
  resumeAgentTask,
  setMessageFeedback,
} from '../../services/chat/store/index.js'
import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { memo, useMemo, useRef } from 'react'
import {
  IconRefreshOutline16,
  IconThumbDownOutline16,
  IconThumbUpOutline16,
  IconWarningOutline16,
} from '../base/icons.js'
import { describeReply } from '../../services/chat/describe.js'
import { canContinueReply } from '../../services/chat/reply.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import { isPluginEnabled, useIntegrations } from '../../services/integrations/store.js'
import type { AssistantMessage as AssistantMessageType } from '../../services/chat/types.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { openSignInWithFollowUp } from '../auth/signInDialogState.js'
import { IconButton } from '../base/IconButton.js'
import { Button } from '../base/Button.js'
import { Tooltip } from '../base/Tooltip.js'
import { showToast } from '../base/toastState.js'
import { SquaresLoader } from '../ui/squares-loader.js'
import { Markdown } from '../markdown/Markdown.js'
import { convertProseQuestionsToCard } from '../../services/chat/clarifyCards.js'
import type { TranslationKey } from '../../i18n/index.js'
import { SiteThumbnails } from '../search/SiteLogo.js'
import { toggleSearchPanel, useSearchPanel } from '../search/searchPanelState.js'
import { ReadAloudButton } from './ReadAloudButton.js'
import { CopyButton } from './CopyButton.js'
import { FollowUps, type FollowUpKind } from './FollowUps.js'
import { ReplyArea } from './ReplyArea.js'
import { AnswerOutline } from './AnswerOutline.js'
import { InteractiveProvider } from './InteractiveCards.js'
import { useReplyView } from './useReplyView.js'
import { usePacedText } from '../markdown/usePacedText.js'
import {
  BranchSwitcher,
  type MessageVersions,
  type SelectMessageVersion,
} from './BranchSwitcher.js'
import styles from './AssistantMessage.module.css'

const TOP_UP_URL = 'https://platform.deepseek.com/top_up'

const useReadAloudEnabled = () => {
  useIntegrations((state) => state.plugins)
  return isPluginEnabled('plugin-read-aloud')
}

const AnswerMarkdown = memo(function AnswerMarkdown({
  markdown,
  streaming,
  cacheKey,
  sources,
}: {
  markdown: string
  streaming: boolean
  cacheKey: string
  sources?: Parameters<typeof Markdown>[0]['sources']
}) {
  const display0 = useMemo(() => convertProseQuestionsToCard(markdown) ?? markdown, [markdown])
  // v2.2 — كشف OpenCode المُوقّت: الدفعات الصغيرة فورية، والتراكم الكبير
  // يُكشف بشرائح 24ms عند حدود الكلمات (لا typewriter ولا تأخير مفتعل).
  const { display, catching } = usePacedText(display0, streaming)
  return (
    <Markdown
      className={clsx(
        'ds-assistant-message-main-content',
        (streaming || catching) && 'ds-streaming'
      )}
      content={display}
      loading={streaming || catching}
      cacheKey={cacheKey}
      disableLink={false}
      sources={sources}
    />
  )
})

export const AssistantMessage = memo(function AssistantMessage({
  sessionId,
  message,
  isLast,
  streaming,
  busy,
  animate,
  versions,
  onSelectVersion,
}: {
  sessionId: string
  message: AssistantMessageType
  isLast: boolean
  streaming: boolean
  busy: boolean
  animate?: boolean
  versions: MessageVersions
  onSelectVersion: SelectMessageVersion
}) {
  const t = useTranslate()
  const view = useReplyView(message, streaming)
  const panelEntry = useSearchPanel((state) => state.entry)
  const notice = streaming ? null : describeReply(message)
  const refused = message.stopReason === 'refusal'
  const answer = refused ? null : view.answer
  const responseText = [answer?.text, notice?.presentation === 'response' ? notice.text : null]
    .filter(Boolean)
    .join('\n\n')
  const noticeCopy = notice
    ? [notice.text, notice.detail].filter(Boolean).join('\n\n')
    : undefined
  const copyText = responseText || noticeCopy
  const summaryEntry = `${message.id}-summary`
  const readAloudEnabled = useReadAloudEnabled()
  const followUpKind: FollowUpKind =
    answer && answer.markdown.includes('```')
      ? 'code'
      : view.searchResults.length > 0
        ? 'search'
        : 'general'
  const answerBodyRef = useRef<HTMLDivElement>(null)
  return (
    <div className={clsx(styles.message, animate && styles.enter)}>
      {/* v2.1 (S2/C2) — حالات الاستمرار والاستئناف: وسم صغير واضح، لا زخرفة */}
      {streaming && message.continuing ? (
        <div className={clsx('flex items-center gap-2 text-sm text-muted-foreground')} aria-live="polite">
          <SquaresLoader />
          <span>{t('replyContinuing')}</span>
        </div>
      ) : null}
      {!streaming && message.autoResume && message.status === 'stopped' ? (
        <div className={clsx('flex items-center gap-2 text-sm text-muted-foreground')} aria-live="polite">
          <IconWarningOutline16 />
          <span>{t('replyInterruptedAwaitingResume')}</span>
        </div>
      ) : null}
      {message.resumedAfterInterruption ? (
        <div className={clsx('flex items-center gap-2 text-sm text-muted-foreground')} aria-live="polite">
          <IconWarningOutline16 />
          <span>{t('replyResumingAfterInterruption')}</span>
        </div>
      ) : null}
      {refused ? null : (
        <ReplyArea
          message={message}
          view={view}
          streaming={streaming}
          hasResponse={!!responseText}
          sessionId={sessionId}
        />
      )}
      {answer ? (
        <>
          {}
          <AnswerOutline bodyRef={answerBodyRef} active={!streaming} content={answer.markdown} />
          {}
          <div ref={answerBodyRef}>
            <InteractiveProvider sessionId={sessionId} messageId={message.id}>
              <AnswerMarkdown
                markdown={answer.markdown}
                streaming={streaming}
                cacheKey={message.id}
                sources={view.sources}
              />
            </InteractiveProvider>
          </div>
        </>
      ) : null}
      {notice?.presentation === 'response' ? (
        <Markdown
          className="ds-assistant-message-main-content"
          content={notice.text}
          loading={false}
          cacheKey={`${message.id}-template`}
          disableLink={false}
        />
      ) : notice?.action === 'signIn' ? (
        // P1.10 — بطاقة خطأ الدخول: الرسالة محفوظة في هذه المحادثة، وزر واحد
        // «Sign in and retry» يعيد إرسالها تلقائياً بعد نجاح الدخول.
        <div className={styles.signInCard} role="alert">
          <div className={styles.signInCardIcon}>
            <IconWarningOutline16 />
          </div>
          <div className={styles.signInCardBody}>
            <div className={styles.signInCardTitle}>{t('replySignInCardTitle')}</div>
            <p className={styles.signInCardText}>{t('replySignInCardText')}</p>
          </div>
          <Button
            variant="primary"
            size="s"
            disabled={busy}
            onClick={() => {
              stopReadAloud()
              openSignInWithFollowUp(() => {
                showToast({ key: 'replySignInDone' })
                regenerateReply(sessionId, message.id)
              })
            }}
          >
            {t('replySignInRetry')}
          </Button>
        </div>
      ) : notice ? (
        <div className={styles.notice}>
          <IconWarningOutline16 />
          <span>
            {notice.text}
            {notice.action === 'apiKey' ? (
              <>
                {' '}
                <button
                  type="button"
                  className={styles.noticeAction}
                  onClick={() => openSettings('data')}
                >
                  {t('changeApiKey')}
                </button>
              </>
            ) : null}
            {/* v0.7.0 — إجراء signIn يُعرض كبطاقة كاملة أعلاه (P1.10) */}
            {notice.action === 'topUp' ? (
              <>
                {' '}
                <a
                  className={styles.noticeAction}
                  href={TOP_UP_URL}
                  target="_blank"
                  rel="noreferrer"
                >
                  {t('topUp')}
                </a>
              </>
            ) : null}
            {notice.action === 'switchModel' ? (
              <>
                {' '}
                <button
                  type="button"
                  className={styles.noticeAction}
                  onClick={() => openSettings('providers')}
                >
                  {t('riskNoticeSwitchModel')}
                </button>
              </>
            ) : null}
            {}
            {message.status === 'error' ? (
              <>
                {' '}
                <button
                  type="button"
                  className={styles.noticeAction}
                  disabled={busy}
                  onClick={() => {
                    stopReadAloud()
                    regenerateReply(sessionId, message.id)
                  }}
                >
                  {t('retry')}
                </button>
              </>
            ) : null}
          </span>
          {}
          {notice.detail ? (
            <span className={styles.noticeDetail}>{notice.detail}</span>
          ) : null}
        </div>
      ) : null}
      {!streaming && !refused && message.claimFlags && message.claimFlags.length > 0 ? (
        <div className={styles.claimFlags} role="note" aria-label={t('claimFlagsTitle')}>
          <span className={styles.claimFlagsIcon} aria-hidden>
            <IconWarningOutline16 />
          </span>
          <div className={styles.claimFlagsBody}>
            {message.claimFlags.map((flag, index) => (
              <div key={index} className={styles.claimFlagRow}>
                {t(flag.key as TranslationKey, { detail: flag.detail ?? '' })}
              </div>
            ))}
          </div>
        </div>
      ) : null}
      {!streaming && !refused && view.searchResults.length > 0 ? (
        <div
          className={clsx(styles.summary, panelEntry === summaryEntry && styles.summaryActive)}
          onClick={() => toggleSearchPanel(summaryEntry, view.searchResults)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              toggleSearchPanel(summaryEntry, view.searchResults)
            }
          }}
          role="button"
          tabIndex={0}
        >
          <SiteThumbnails sources={view.searchResults} />
          <span>
            {t(
              view.searchResults.length === 1 ? 'messageSearchSummary' : 'messageSearchSummaries',
              { count: view.searchResults.length }
            )}
          </span>
        </div>
      ) : null}
      {streaming ? null : (
        <div className={styles.bottom}>
          <BranchSwitcher versions={versions} disabled={busy} onSelect={onSelectVersion} />
          <div className={clsx(styles.actions, isLast && styles.alwaysShow)}>
            {copyText ? (
              <Tooltip content={t('feedbackUp')} placement="bottom">
                <button
                  type="button"
                  className={clsx(
                    styles.feedbackButton,
                    message.feedback === 'up' && styles.feedbackActive
                  )}
                  aria-label={t('feedbackUp')}
                  aria-pressed={message.feedback === 'up'}
                  onClick={() => {
                    setMessageFeedback(
                      sessionId,
                      message.id,
                      message.feedback === 'up' ? undefined : 'up'
                    )
                    if (message.feedback !== 'up') {
                      showToast({ key: 'feedbackThanks' })
                    }
                  }}
                >
                  <IconThumbUpOutline16 />
                </button>
              </Tooltip>
            ) : null}
            {copyText ? (
              <Tooltip content={t('feedbackDown')} placement="bottom">
                <button
                  type="button"
                  className={clsx(
                    styles.feedbackButton,
                    message.feedback === 'down' && styles.feedbackActive
                  )}
                  aria-label={t('feedbackDown')}
                  aria-pressed={message.feedback === 'down'}
                  onClick={() => {
                    setMessageFeedback(
                      sessionId,
                      message.id,
                      message.feedback === 'down' ? undefined : 'down'
                    )
                    if (message.feedback !== 'down') {
                      showToast({ key: 'feedbackThanks' })
                    }
                  }}
                >
                  <IconThumbDownOutline16 />
                </button>
              </Tooltip>
            ) : null}
            {copyText ? <CopyButton text={copyText} /> : null}
            {responseText && !refused && readAloudEnabled ? (
              <ReadAloudButton messageId={message.id} text={responseText} />
            ) : null}
            <IconButton
              icon={<IconRefreshOutline16 />}
              tooltip={t('regenerate')}
              tooltipPlacement="bottom"
              disabled={busy || refused}
              onClick={() => {
                stopReadAloud()
                regenerateReply(sessionId, message.id)
              }}
            />
          </div>
          {isLast && canContinueReply(message) ? (
            <Button
              variant="outlined"
              size="s"
              className={styles.continueButton}
              disabled={busy}
              onClick={() => {
                stopReadAloud()
                continueReply(sessionId, message.id)
              }}
            >
              {t('continueGenerating')}
            </Button>
          ) : null}
          {}
          {isLast && !busy && (message.status === 'stopped' || message.status === 'error') && hasResumableTask(sessionId) ? (
            <Button
              variant="primary"
              size="s"
              className={styles.continueButton}
              onClick={() => {
                if (!resumeAgentTask(sessionId)) {
                  showToast({ key: 'resumeTaskFailed', type: 'error' })
                }
              }}
            >
              {t('resumeTaskAction')}
            </Button>
          ) : null}
        </div>
      )}
      {!streaming && !busy && !refused && isLast && responseText && message.status === 'done' ? (
        <FollowUps sessionId={sessionId} kind={followUpKind} markdown={responseText} />
      ) : null}
    </div>
  )
})
