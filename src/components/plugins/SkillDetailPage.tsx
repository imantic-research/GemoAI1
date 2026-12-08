import clsx from 'clsx'
import { useEffect, useMemo } from 'react'
import { ArrowLeft } from 'lucide-react'
import { useTranslate } from '../../i18n/index.js'
import { useIsMobile } from '../../app/viewport.js'
import { hydrateBuiltinSkillPrompts, toggleSkill, useIntegrations } from '../../services/integrations/store.js'
import { openPage } from '../../services/nav.js'
import { newChat } from '../../services/chat/store/index.js'
import { setDraftSkill } from '../../services/chat/drafts.js'
import { closeMobileSider } from '../sider/mobileSiderState.js'
import { showToast } from '../base/toastState.js'
import { SkillIconTile } from './IconTile.js'
import { Markdown } from '../markdown/Markdown.js'
import { MobileHeader } from '../session/MobileHeader.js'
import styles from './SkillDetailPage.module.css'

/**
 * Skill 详情页 — v0.6.1 design pass（两条根需求 + 新命令）：
 *
 * 1. «لما اضغط علي اسم سكيلز … اقدر ادخل صفحه وتضهرلي شنوا مكتوب في سكيلز»：
 *    从 Skills Center 点名字进来，整页展示该技能真实 SKILL.md 的全文
 *    （Markdown 渲染 —— 与聊天正文同一条渲染链路）。
 *
 * 2. «من اسفل نفس تصميم Mistral ai طريقه Try skill و زر اخر Disable skill»：
 *    底部吸底操作条 —— 次级在上、主级在下，胶囊形占满宽。
 *
 * 3. v0.6.1 新命令：
 *    «try Skill or Disabled skill خليها زر زجاجي» → 两枚按钮玻璃化
 *      （半透明底 + backdrop blur + 细描边 + 顶部内高光）；
 *    «صلح كلمه try skill and disable skill لازمهم في وسط» → 文字强制水平垂直居中。
 *    «لما اضغط علي try skill … لازم تضهر اسم سكيلز في صندوق ارسال محاط بي صندوق
 *      رمادي خفيف» → Try skill 还会把 {id, name} 写进新会话草稿（setDraftSkill），
 *      composer 里出现带电光扫过动画的技能名 chip。
 */
const firstLineOf = (prompt: string): string => prompt.split('\n').find((row) => row.trim()) ?? ''

export const SkillDetailPage = ({ skillId }: { skillId: string }) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const skill = useIntegrations((state) => state.skills.find((entry) => entry.id === skillId))
  const cacheKey = useMemo(() => `skill-detail:${skillId}`, [skillId])
  // الجولة 5: ضمان hydration أجسام المهارات حتى لو فُتحت الصفحة مباشرة (نفس الكاش، بلا إعادة تحميل)
  useEffect(() => {
    void hydrateBuiltinSkillPrompts()
  }, [])

  if (!skill) {
    return (
      <div className={styles.container}>
        {isMobile ? <MobileHeader /> : null}
        <div className={clsx(styles.page, 'motion-page')}>
          <div className={styles.header}>
            <button
              type="button"
              className={styles.backButton}
              aria-label={t('skillDetailBack')}
              onClick={() => openPage('plugins')}
            >
              <ArrowLeft size={18} aria-hidden />
            </button>
            <h1 className={styles.headerTitle}>{t('skillDetailTitle')}</h1>
          </div>
          <div className={styles.empty}>{t('skillsEmptyTitle')}</div>
        </div>
      </div>
    )
  }

  const trySkill = () => {
    if (!skill.enabled) {
      toggleSkill(skill.id, true)
    }
    // «لازم تضهر اسم سكيلز في صندوق ارسال» — 挂到新会话草稿上，composer 渲染 chip。
    setDraftSkill(null, { id: skill.id, name: skill.name })
    newChat()
    openPage('chat')
    closeMobileSider()
    showToast({ key: 'skillTried', params: { name: skill.name } })
  }

  return (
    <div className={styles.container}>
      {isMobile ? <MobileHeader /> : null}
      <div className={clsx(styles.page, 'motion-page')}>
        <div className={styles.header}>
          <button
            type="button"
            className={styles.backButton}
            aria-label={t('skillDetailBack')}
            onClick={() => openPage('plugins')}
          >
            <ArrowLeft size={18} aria-hidden />
          </button>
          <h1 className={styles.headerTitle}>{t('skillDetailTitle')}</h1>
        </div>

        <div className={styles.hero}>
          <span className={styles.heroIcon}>
            <SkillIconTile size={52} />
          </span>
          <h2 className={styles.name}>{skill.name}</h2>
          <p className={styles.summary}>{firstLineOf(skill.prompt)}</p>
          <span className={clsx(styles.stateBadge, skill.enabled ? styles.stateOn : styles.stateOff)}>
            {skill.enabled ? t('skillStateOn') : t('skillStateOff')}
          </span>
        </div>

        <div className={styles.instructions}>
          <h3 className={styles.sectionTitle}>{t('skillDetailInstructions')}</h3>
          {/* 真实 SKILL.md 全文（内库已存整篇 markdown）—— 与聊天正文同一渲染链 */}
          <Markdown content={skill.prompt} loading={false} cacheKey={cacheKey} disableLink />
        </div>
      </div>

      {/* 吸底操作条（Mistral 同款 + 玻璃化）：毛玻璃底 + 上缘细灰线 + 胶囊按钮纵排 */}
      <div className={styles.actionBar}>
        <button
          type="button"
          className={clsx(styles.actionButton, styles.secondaryButton)}
          aria-pressed={skill.enabled}
          onClick={() => toggleSkill(skill.id, !skill.enabled)}
        >
          {skill.enabled ? t('skillDisable') : t('skillEnable')}
        </button>
        <button
          type="button"
          className={clsx(styles.actionButton, styles.primaryButton)}
          onClick={trySkill}
        >
          {t('skillTry')}
        </button>
      </div>
    </div>
  )
}
