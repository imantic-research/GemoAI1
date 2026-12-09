import clsx from 'clsx'
import { useMemo } from 'react'
import { ArrowLeft } from '../base/lucideMood.js'
import { useTranslate } from '../../i18n/index.js'
import { useIsMobile } from '../../app/viewport.js'
import { toggleSkill, useIntegrations } from '../../services/integrations/store.js'
import { useSkillBank, type Skill as BankSkill } from '../../services/tools/skills.js'
import { openPage } from '../../services/nav.js'
import { newChat } from '../../services/chat/store/index.js'
import { setDraftSkill, setDraftText } from '../../services/chat/drafts.js'
import { closeMobileSider } from '../sider/mobileSiderState.js'
import { showToast } from '../base/toastState.js'
import { SkillIconTile } from './IconTile.js'
import { Markdown } from '../markdown/Markdown.js'
import { MobileHeader } from '../session/MobileHeader.js'
import styles from './SkillDetailPage.module.css'

/**
 * Skill 详情页 — v0.7.0 (P1.8/P1.9 + P0.3):
 *
 * 1. P1.8: صفحة يسارية — الوصف والنص بعمود 65ch محاذاة يسار (لا توسيط)،
 *    وشريط الإجراءات السفلي صار غير شفاف (خلفية صلبة) مع padding سفلي
 *    يشمل المساحة الآمنة للهواتف.
 * 2. P1.9: «Try skill» يفعّل المهارة ويبدأ الشات فوراً: جلسة جديدة + شريحة
 *    المهارة في صندوق الإرسال + نص افتتاحي جاهز + تركيز على الصندوق — لا
 *    يدوّر المستخدم على شيء.
 * 3. P0.3: يدعم مهارات الـBank (المعرف "bank:<id>") — عرض الخطة المتعلَّمة
 *    مع زر «Use in chat» وحذف.
 */
const firstLineOf = (prompt: string): string => prompt.split('\n').find((row) => row.trim()) ?? ''

const focusComposer = () => {
  window.setTimeout(() => {
    document.querySelector<HTMLTextAreaElement>('[data-chat-input]')?.focus()
  }, 120)
}

const startChatWithSkill = (skillId: string, name: string, starterKey: 'skillTried' | 'skillBankUsed', starterText: string) => {
  // P1.9 — تفعيل + بدء الشات فوراً: الجلسة الجديدة ترث شريحة المهارة والنص الافتتاحي
  setDraftSkill(null, { id: skillId, name })
  setDraftText(null, starterText)
  newChat()
  openPage('chat')
  closeMobileSider()
  focusComposer()
  showToast({ key: starterKey, params: { name } })
}

export const SkillDetailPage = ({ skillId }: { skillId: string }) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const isBankSkill = skillId.startsWith('bank:')
  const plainId = isBankSkill ? skillId.slice('bank:'.length) : skillId
  const skill = useIntegrations((state) =>
    isBankSkill ? undefined : state.skills.find((entry) => entry.id === skillId)
  )
  const bankSkill = useSkillBank((state) =>
    isBankSkill ? state.skills.find((entry) => entry.id === plainId) : undefined
  )
  const cacheKey = useMemo(() => `skill-detail:${skillId}`, [skillId])

  if (!skill && !bankSkill) {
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
    if (skill) {
      if (!skill.enabled) {
        toggleSkill(skill.id, true)
      }
      startChatWithSkill(
        skill.id,
        skill.name,
        'skillTried',
        t('skillTryStarter', { name: skill.name })
      )
      return
    }
  }

  const useBankSkill = (entry: BankSkill) => {
    // «Use in chat»: نفس بدء الشات الفوري — الخطة تُلصق كنص افتتاحي قابل للتحرير
    startChatWithSkill(
      `bank:${entry.id}`,
      entry.name,
      'skillBankUsed',
      t('skillBankStarter', {
        name: entry.name,
        steps: entry.steps.map((step, index) => `${index + 1}. ${step}`).join('\n'),
      })
    )
  }

  const name = skill?.name ?? bankSkill?.name ?? ''
  const summary = skill
    ? (skill.description ?? firstLineOf(skill.prompt))
    : (bankSkill?.description ?? '')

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

        {/* P1.8 — Hero يساري: العمود 65ch، الوصف محاذاة يسار */}
        <div className={styles.hero}>
          <span className={styles.heroIcon}>
            <SkillIconTile size={52} />
          </span>
          <div className={styles.heroText}>
            <h2 className={styles.name}>{name}</h2>
            <p className={styles.summary}>{summary}</p>
            <span
              className={clsx(
                styles.stateBadge,
                (skill?.enabled ?? false) && styles.stateOn,
                !(skill?.enabled ?? false) && styles.stateOff
              )}
            >
              {isBankSkill
                ? t('skillsBankBadge')
                : skill?.enabled
                  ? t('skillStateOn')
                  : t('skillStateOff')}
            </span>
          </div>
        </div>

        {bankSkill ? (
          <div className={styles.instructions}>
            <h3 className={styles.sectionTitle}>{t('skillDetailInstructions')}</h3>
            <Markdown
              content={[
                bankSkill.description,
                '',
                ...bankSkill.steps.map((step, index) => `${index + 1}. ${step}`),
                bankSkill.triggers.length > 0
                  ? `\n**${t('skillBankTriggers')}:** ${bankSkill.triggers.join(', ')}`
                  : '',
                `\n**${t('skillBankVersion')}:** v${bankSkill.version} · **${t(
                  'skillsBankUses'
                )}:** ${bankSkill.uses}`,
              ]
                .filter(Boolean)
                .join('\n')}
              loading={false}
              cacheKey={cacheKey}
              disableLink
            />
          </div>
        ) : skill ? (
          <div className={styles.instructions}>
            <h3 className={styles.sectionTitle}>{t('skillDetailInstructions')}</h3>
            <Markdown content={skill.prompt} loading={false} cacheKey={cacheKey} disableLink />
          </div>
        ) : null}
      </div>

      {/* P1.8 — 吸底操作条 غير شفاف: خلفية صلبة + padding سفلي مع المساحة الآمنة */}
      <div className={styles.actionBar}>
        {skill ? (
          <button
            type="button"
            className={clsx(styles.actionButton, styles.secondaryButton)}
            aria-pressed={skill.enabled}
            onClick={() => toggleSkill(skill.id, !skill.enabled)}
          >
            {skill.enabled ? t('skillDisable') : t('skillEnable')}
          </button>
        ) : null}
        <button
          type="button"
          className={clsx(styles.actionButton, styles.primaryButton)}
          onClick={() => {
            if (skill) {
              trySkill()
            } else if (bankSkill) {
              useBankSkill(bankSkill)
            }
          }}
        >
          {skill ? t('skillTry') : t('skillBankUse')}
        </button>
      </div>
    </div>
  )
}
