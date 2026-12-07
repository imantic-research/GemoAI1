import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import type { Session } from '../../services/chat/types.js'
import { getPersona } from '../../services/agent/personas.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { SessionStopPill } from '../chatInput/StopPill.js'
import { MessageList } from '../messages/MessageList.js'
import { FilesHeaderButton } from './FilesHeaderButton.js'
import { MobileHeader } from './MobileHeader.js'
// v1.40.0: محدد النماذج العلوي بأسلوب Manus — كبسولة في رأس الجلسة
import { ModelSelectorTop } from './ModelSelectorTop.js'
import styles from './SessionView.module.css'

/** 会话页：标题栏（移动端为顶栏）+ 消息列表，输入框吸底；
 * 智能体会话的标题栏展示所选专家（化身 + 名称）。
 * v1.0.3：头行新增 Files 按钮 —— 会话级文件实时追踪入口（徽标计数 + 执行期脉冲）。 */
export const SessionView = ({
  session,
  streaming,
}: {
  session: Session
  streaming: boolean
}) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const title = session.title || t('untitledChat')
  const persona = session.mode === 'agent' ? getPersona(session.agentId) : undefined
  return (
    <div className={styles.view}>
      {isMobile ? (
        <MobileHeader title={title} sessionId={session.id} />
      ) : (
        <div className={styles.header}>
          {/* v1.43.0（用户命令 «اقلب اتجاهه لي عكس بجنب سلايد بار»）：模型选择器迁到
              头部 inline-start（紧邻侧栏一侧）—— 与参考截图（Manus 顶部左侧
              «Model ▾»）完全一致；Files 等操作仍贴右侧。
              v1.45.0（用户命令 «اسم جلسه تضهر زيلها زيلها خليها فقط تضهر لي موجوده
              في سايد با ر»）：会话标题不再出现在顶栏 —— 与 Claude / ChatGPT 一致，
              标题只活在侧栏会话列表里；智能体会话保留一枚安静的专家徽章。 */}
          <ModelSelectorTop />
          {persona ? (
            <span className={styles.agentBadge} title={persona.name}>
              <img className={styles.agentBadgeAvatar} src={persona.avatar} alt="" />
              <span className={styles.agentBadgeName}>{persona.name}</span>
            </span>
          ) : null}
          <div className={styles.headerActions}>
            <FilesHeaderButton sessionId={session.id} />
          </div>
        </div>
      )}
      <MessageList
        session={session}
        streaming={streaming}
        footer={
          <div className={styles.inputContainer}>
            <SessionStopPill sessionId={session.id} />
            <ChatInput sessionId={session.id} />
            <div className={styles.caveat}>{t('contentCaveat')}</div>
          </div>
        }
      />
    </div>
  )
}
