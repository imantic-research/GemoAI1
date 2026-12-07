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
import {
  continueReply,
  hasResumableTask,
  regenerateReply,
  resumeAgentTask,
  setMessageFeedback,
  useChatStore,
} from '../../services/chat/store/index.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import { isPluginEnabled, useIntegrations } from '../../services/integrations/store.js'
import type { AssistantMessage as AssistantMessageType } from '../../services/chat/types.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { openSignIn } from '../auth/signInDialogState.js'
import { IconButton } from '../base/IconButton.js'
import { Button } from '../base/Button.js'
import { Tooltip } from '../base/Tooltip.js'
import { showToast } from '../base/toastState.js'
import { Markdown } from '../markdown/Markdown.js'
// v1.48.0 Clarify Interceptor：纯文本提问列表 → gemo-interactive 问卷卡的根修网络
import { convertProseQuestionsToCard } from '../../services/chat/clarifyCards.js'
import { SiteThumbnails } from '../search/SiteLogo.js'
import { toggleSearchPanel, useSearchPanel } from '../search/searchPanelState.js'
import { ReadAloudButton } from './ReadAloudButton.js'
import { CopyButton } from './CopyButton.js'
import { FollowUps, type FollowUpKind } from './FollowUps.js'
import { ProjectFiles } from './ProjectFiles.js'
import { extractDeliveredFilesFromMessage } from '../../services/chat/fileDelivery.js'
import { ReplyArea } from './ReplyArea.js'
import { AnswerOutline } from './AnswerOutline.js'
import { InteractiveProvider } from './InteractiveCards.js'
import { useReplyView } from './useReplyView.js'
import { useSmoothStream } from './useSmoothStream.js'
import {
  BranchSwitcher,
  type MessageVersions,
  type SelectMessageVersion,
} from './BranchSwitcher.js'
import styles from './AssistantMessage.module.css'

const TOP_UP_URL = 'https://platform.deepseek.com/top_up'

/** 朗读插件的开关；订阅插件列表以便即时生效 */
const useReadAloudEnabled = () => {
  useIntegrations((state) => state.plugins)
  return isPluginEnabled('plugin-read-aloud')
}

/** 回答正文：流式期间经平滑缓冲逐字释出（词级淡入），配合呼吸光标 */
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
  // v1.48.0（用户命令 «لما مايعرف شي لازم يسئل بي نضام Question مش نص حر»）:
  // 根修兜底 —— 模型违约用纯文本问句列表时，展示层在单一入口把它重建为
  // gemo-interactive 问卷卡（确定性转换，无额外网络请求）。含任何 fence /
  // 结构化内容的回复永不触碰（convertProseQuestionsToCard 内部把关）。
  // useMemo 保证同一内容稳定散列（卡片 key / 状态持久化不受影响）。
  const display0 = useMemo(() => convertProseQuestionsToCard(markdown) ?? markdown, [markdown])
  const { display, catching } = useSmoothStream(display0, streaming)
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
  /** 本次视图期间新到达的消息：入场 fade/slide 动画 */
  animate?: boolean
  versions: MessageVersions
  onSelectVersion: SelectMessageVersion
}) {
  const t = useTranslate()
  const view = useReplyView(message, streaming)
  const panelEntry = useSearchPanel((state) => state.entry)
  const notice = streaming ? null : describeReply(message)
  // 安全拒绝：已下发的思考与正文按协议丢弃，只显示模板答复。
  const refused = message.stopReason === 'refusal'
  const answer = refused ? null : view.answer
  const responseText = [answer?.text, notice?.presentation === 'response' ? notice.text : null]
    .filter(Boolean)
    .join('\n\n')
  // v1.22.1：错误提示的复制文本包含服务商原始报文（detail）—— 复制出去的是完整真相
  const noticeCopy = notice
    ? [notice.text, notice.detail].filter(Boolean).join('\n\n')
    : undefined
  const copyText = responseText || noticeCopy
  const summaryEntry = `${message.id}-summary`
  const readAloudEnabled = useReadAloudEnabled()
  // 跟进建议按回答形态选择：含代码 → 代码；带搜索来源 → 搜索；否则通用
  const followUpKind: FollowUpKind =
    answer && answer.markdown.includes('```')
      ? 'code'
      : view.searchResults.length > 0
        ? 'search'
        : 'general'
  // 文件交付：只要真正通过 write_file / web_download 交付的文件就展示面板；
  // v1.0.6 一个系统：普通对话与 Agent 同样可用工具，不再看任何开关 ——
  // 只有真实落盘的交付块才会出现在这里。普通聊天里的代码块永远不自动变成文件卡
  // （下载入口就在代码块标题栏）。
  const deliveryFiles = !streaming ? extractDeliveredFilesFromMessage(message.blocks) : []
  // v1.5.0：Claude 风格六辐星芒已移入 ReplyArea 的分界线行（与发丝线同排，
  // 不再浮空在正文上方）—— sessionMode 订阅随之迁走。
  const sessionTitle = useChatStore(
    (state) => state.sessions.find((summary) => summary.id === sessionId)?.title ?? sessionId
  )
  // v9.6.1 长回答导航：正体容器引用（完成后收集 h1–h4 生成目录条）
  const answerBodyRef = useRef<HTMLDivElement>(null)
  return (
    <div className={clsx(styles.message, animate && styles.enter)}>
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
          {/* v9.6.1：长回答目录条（≥ 4 个标题才出现，流式期间不评估） */}
          <AnswerOutline bodyRef={answerBodyRef} active={!streaming} content={answer.markdown} />
          {/* v1.0.8 Interactive Response Engine：消息上下文供给卡片（会话 + 消息 id） */}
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
      {!streaming && deliveryFiles.length > 0 ? (
        <ProjectFiles files={deliveryFiles} projectName={sessionTitle} sessionId={sessionId} />
      ) : null}
      {notice?.presentation === 'response' ? (
        <Markdown
          className="ds-assistant-message-main-content"
          content={notice.text}
          loading={false}
          cacheKey={`${message.id}-template`}
          disableLink={false}
        />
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
            {notice.action === 'signIn' ? (
              <>
                {' '}
                <button
                  type="button"
                  className={styles.noticeAction}
                  onClick={() => openSignIn('signin')}
                >
                  {t('replySignInAction')}
                </button>
              </>
            ) : null}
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
            {/* 网络/请求失败：一键重试（重新生成该回复） */}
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
          {/* v1.22.1：服务商原始报文（如内容风控拒绝原文）—— 灰色小字保真展示。
              真相永远可见、可复制，但不喧宾夺主（诚实的次要层级）。 */}
          {notice.detail ? (
            <span className={styles.noticeDetail}>{notice.detail}</span>
          ) : null}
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
          {/* v9.5.1 Session Resume：存在可恢复检查点时，从最后现场继续（不重复已完成步骤） */}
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
