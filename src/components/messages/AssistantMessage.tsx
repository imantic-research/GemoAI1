import {
  continueReply,
  regenerateReply,
  setMessageFeedback,
} from '../../services/chat/store/index.js'
import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { memo, useMemo, useRef } from 'react'
import { IconWarningOutline16 } from '../base/icons.js'
import {
  MaterialRegenerateIcon,
  MaterialThumbDownIcon,
  MaterialThumbUpIcon,
} from './MaterialActionIcons.js'
import { describeReply } from '../../services/chat/describe.js'
import { canContinueReply } from '../../services/chat/reply.js'
import type { AssistantMessage as AssistantMessageType } from '../../services/chat/types.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { openSignInWithFollowUp } from '../auth/signInDialogState.js'
import { IconButton } from '../base/IconButton.js'
import { Button } from '../base/Button.js'
import { Tooltip } from '../base/Tooltip.js'
import { showToast } from '../base/toastState.js'
import { Loader } from '../ui/loader.js'
import { Markdown } from '../markdown/Markdown.js'
import type { TranslationKey } from '../../i18n/index.js'
import { Citations, toCitationItems } from '../search/Citations.js'
import { CopyButton } from './CopyButton.js'
import { FollowUps, type FollowUpKind } from './FollowUps.js'
import { ReplyArea } from './ReplyArea.js'
import { AnswerOutline } from './AnswerOutline.js'
import { InteractiveProvider } from './InteractiveCards.js'
import { stripProseQuestionnaire } from '../../services/chat/interactive.js'
import { useReplyView } from './useReplyView.js'
import {
  BranchSwitcher,
  type MessageVersions,
  type SelectMessageVersion,
} from './BranchSwitcher.js'
import styles from './AssistantMessage.module.css'

const TOP_UP_URL = 'https://platform.deepseek.com/top_up'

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
  // طبقة كشف واحدة فقط: `Markdown` نفسه يدير paced-text. التشغيل المزدوج
  // هنا (ثم داخل Markdown) كان يضاعف حالة البث لكل توكن ويؤخر الظهور.
  return (
    <Markdown
      className={clsx(
        'ds-assistant-message-main-content',
        streaming && 'ds-streaming'
      )}
      content={markdown}
      loading={streaming}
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
  const notice = streaming ? null : describeReply(message)
  const refused = message.stopReason === 'refusal'
  const answer = view.answer
  const responseText = [answer?.text, notice?.presentation === 'response' ? notice.text : null]
    .filter(Boolean)
    .join('\n\n')
  const noticeCopy = notice
    ? [notice.text, notice.detail].filter(Boolean).join('\n\n')
    : undefined
  const copyText = responseText || noticeCopy
  /* v2.14 — the inline markers inside the answer link into this same
     collection: one entry id per message keeps marker clicks, timeline
     rows and the disclosure in one ownership scope. */
  const citationsEntry = message.id
  const followUpKind: FollowUpKind =
    answer && answer.markdown.includes('```')
      ? 'code'
      : view.searchResults.length > 0
        ? 'search'
        : 'general'
  const answerBodyRef = useRef<HTMLDivElement>(null)
  const displayMarkdown = useMemo(
    () => (answer ? (streaming ? answer.markdown : stripProseQuestionnaire(answer.markdown)) : ''),
    [answer, streaming]
  )
  return (
    <div className={clsx(styles.message, animate && styles.enter)}>
      {/* v2.1 (S2/C2) — حالات الاستمرار والاستئناف: وسم صغير واضح، لا زخرفة */}
      {streaming && message.continuing ? (
        <div className={clsx('flex items-center gap-2 text-sm text-muted-foreground')} aria-live="polite">
          <Loader size="sm" width={18} height={18} color="#f97316" shape="sphere" variant="dither" />
          <span>{t('replyContinuing')}</span>
        </div>
      ) : null}
      {!streaming && message.autoResume && message.status === 'stopped' ? (
        <div className={clsx('flex items-center gap-2 text-sm text-muted-foreground')} aria-live="polite">
          <IconWarningOutline16 />
          <span>{t('replyInterruptedAwaitingResume')}</span>
        </div>
      ) : null}
      <ReplyArea
        message={message}
        view={view}
        streaming={streaming}
        hasResponse={!!responseText}
        sessionId={sessionId}
      />
      {answer ? (
        <>
          {}
          <AnswerOutline bodyRef={answerBodyRef} active={!streaming} content={displayMarkdown} />
          {}
          <div ref={answerBodyRef}>
            <InteractiveProvider sessionId={sessionId} messageId={message.id}>
              <AnswerMarkdown
                markdown={displayMarkdown}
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
        <div
          className={clsx(styles.notice, notice.tone !== 'soft' && styles.noticeError)}
          role={notice.tone !== 'soft' ? 'alert' : 'status'}
        >
          <IconWarningOutline16 />
          <span>
            {notice.text}
            {notice.action === 'apiKey' ? (
              <>
                {' '}
                <button
                  type="button"
                  className={styles.noticeAction}
                  /* v3.8.1 — زر «Change API Key» كان يفتح قسم Data (لا يوجد فيه
                     حقل مفتاح)؛ حقل المفتاح في قسم Providers. */
                  onClick={() => openSettings('providers')}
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
      {/* v2.14 (beUI 2026 «Citations»): the old side-panel sources design is
          retired from the roots. Sources now render as an inline, collapsible
          collection owned by THIS response — stacked favicons + count, opening
          into numbered rows (favicon + title + domain). It streams in
          progressively during research, and inline [citation:N] markers below
          light their row through the same entry. */}
      {!refused && view.sources.length > 0 ? (
        <Citations entry={citationsEntry} citations={toCitationItems(view.sources)} />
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
                  <MaterialThumbUpIcon filled={message.feedback === 'up'} />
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
                  <MaterialThumbDownIcon filled={message.feedback === 'down'} />
                </button>
              </Tooltip>
            ) : null}
            {copyText ? <CopyButton text={copyText} /> : null}
            <IconButton
              icon={<MaterialRegenerateIcon />}
              tooltip={t('regenerate')}
              tooltipPlacement="bottom"
              disabled={busy || refused}
              onClick={() => {
                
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
                
                continueReply(sessionId, message.id)
              }}
            >
              {t('continueGenerating')}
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
