import clsx from 'clsx'
import { useMemo, useState } from 'react'
import { ArrowLeft } from '../base/lucideMood.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { useIsMobile } from '../../app/viewport.js'
import { removeSkill, toggleSkill, updateSkill, useIntegrations } from '../../services/integrations/store.js'
import { removeSkill as removeBankSkill, useSkillBank, type Skill as BankSkill } from '../../services/tools/skills.js'
import { openPage } from '../../services/nav.js'
import { newChat } from '../../services/chat/store/index.js'
import { setDraftSkill, setDraftText } from '../../services/chat/drafts.js'
import { closeMobileSider } from '../sider/mobileSiderState.js'
import { showToast } from '../base/toastState.js'
import { SkillIconTile } from './IconTile.js'
import { EMPTY_SKILL_DRAFT, SkillDraftFields, validateSkillDraft, type SkillDraft } from './PluginCenter.js'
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
 * 4. v3.9: وضع «Edit» يحفظ عبر updateSkill، و«Delete skill» بخطوتين (الضغطة
 *    الأولى تُسلّح التأكيد فقط) تحذف عبر removeSkill ثم تعود لقائمة المهارات.
 *    القواعد من المخزن نفسه: removeSkill يرفض المهارات المدمجة (builtIn)،
 *    ومخزن Bank يحذف أي مهارة متعلَّمة، ولا يوفّر تحريراً لها.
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
  /* v3.9 — Edit mode and the armed delete are keyed by the id they belong to, so
     opening another skill on the same mounted page never inherits either one. */
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState<SkillDraft>(EMPTY_SKILL_DRAFT)
  const [draftError, setDraftError] = useState<TranslationKey | null>(null)
  const [armedDeleteId, setArmedDeleteId] = useState<string | null>(null)
  const [deleteRejected, setDeleteRejected] = useState(false)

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

  const editing = skill !== undefined && editingId === skill.id
  /* Two-step delete: the first click only arms it; the click on «Confirm delete»
     is the one that calls the store. */
  const deleteArmed = armedDeleteId === skillId
  /* The store's own rules, followed exactly: `removeSkill` refuses a built-in
     skill (it returns false and keeps it), while the Bank store removes any
     learned skill. The action is offered only where it can succeed. */
  const canDelete = bankSkill !== undefined || (skill !== undefined && !skill.builtIn)
  /* v3.9 — البذور المدمجة للقراءة: تعديلها كان يستبدل نصها الأصلي بلا أي
     إرجاع. المهارات الشخصية فقط تُعدَّل (المستخدمة من `addSkill`). */
  const canEdit = skill !== undefined && !skill.builtIn && bankSkill === undefined

  const startEdit = () => {
    if (!skill) {
      return
    }
    setDraft({ name: skill.name, description: skill.description ?? '', prompt: skill.prompt })
    setDraftError(null)
    setArmedDeleteId(null)
    setEditingId(skill.id)
  }

  const cancelEdit = () => {
    setEditingId(null)
    setDraftError(null)
  }

  const saveEdit = () => {
    if (!skill) {
      return
    }
    const issue = validateSkillDraft(draft)
    if (issue) {
      setDraftError(issue)
      return
    }
    const name = draft.name.trim()
    // `enabled` is kept as it is: editing never flips the switch. An emptied
    // description is stored as undefined, which is the store's "no description".
    updateSkill(skill.id, {
      name,
      prompt: draft.prompt.trim(),
      enabled: skill.enabled,
      description: draft.description.trim() || undefined,
    })
    setEditingId(null)
    setDraftError(null)
    showToast({ key: 'skillsEditSaved', params: { name } })
  }

  const clickDelete = () => {
    if (!deleteArmed) {
      setDeleteRejected(false)
      setArmedDeleteId(skillId)
      return
    }
    let removed = false
    if (bankSkill) {
      // The Bank store removes a learned skill unconditionally.
      removeBankSkill(plainId)
      removed = true
    } else if (skill) {
      removed = removeSkill(skill.id)
    }
    if (!removed) {
      // The store refused (a built-in skill): say so instead of leaving the page.
      setDeleteRejected(true)
      setArmedDeleteId(null)
      return
    }
    openPage('plugins')
  }

  const name = skill?.name ?? bankSkill?.name ?? ''
  const summary = skill
    ? (skill.description ?? firstLineOf(skill.prompt))
    : (bankSkill?.description ?? '')

  return (
    <div className={styles.container}>
      {isMobile ? <MobileHeader /> : null}
      <div className={clsx(styles.page, 'motion-page', canDelete && !editing && styles.pageDeletable)}>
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

        {editing && skill ? (
          <form
            className={styles.editForm}
            aria-label={t('skillsEditTitle')}
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              saveEdit()
            }}
          >
            <h2 className={styles.editTitle}>{t('skillsEditTitle')}</h2>
            <SkillDraftFields
              id="edit-skill"
              autoFocus
              draft={draft}
              error={draftError}
              onChange={(next) => {
                setDraft(next)
                if (draftError) {
                  setDraftError(null)
                }
              }}
            />
          </form>
        ) : (
          <>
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
                    `\n**${t('skillBankVersion')}:** v${bankSkill.version} · ${t('skillsBankUses', { count: bankSkill.uses })}`,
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
          </>
        )}
      </div>

      {/* P1.8 — 吸底操作条 غير شفاف: خلفية صلبة + padding سفلي مع المساحة الآمنة */}
      <div className={styles.actionBar}>
        {editing && skill ? (
          <div className={styles.actionRow}>
            <button
              type="button"
              className={clsx(styles.actionButton, styles.secondaryButton)}
              onClick={cancelEdit}
            >
              {t('cancel')}
            </button>
            <button
              type="button"
              className={clsx(styles.actionButton, styles.primaryButton)}
              onClick={saveEdit}
            >
              {t('skillsEditSave')}
            </button>
          </div>
        ) : (
          <>
            {canDelete ? (
              <div className={styles.confirmGroup} role="group" aria-label={t('skillsDeleteAction')}>
                {deleteRejected ? (
                  <p className={styles.actionAlert} role="alert">
                    {t('skillsDeleteRejected')}
                  </p>
                ) : null}
                {deleteArmed ? (
                  <p className={styles.confirmText} id="skill-delete-warning">
                    {t('skillsDeleteWarning')}
                  </p>
                ) : null}
                <div className={styles.confirmRow}>
                  {deleteArmed ? (
                    <button type="button" className={styles.quietButton} onClick={() => setArmedDeleteId(null)}>
                      {t('cancel')}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={clsx(styles.quietButton, deleteArmed ? styles.confirmButton : styles.quietButtonDanger)}
                    aria-pressed={deleteArmed}
                    aria-describedby={deleteArmed ? 'skill-delete-warning' : undefined}
                    onClick={clickDelete}
                  >
                    {deleteArmed ? t('skillsDeleteConfirm') : t('skillsDeleteAction')}
                  </button>
                </div>
              </div>
            ) : null}
            {skill ? (
              <div className={styles.actionRow}>
                <>
                  {canEdit ? (
                    <button
                      type="button"
                      className={clsx(styles.actionButton, styles.secondaryButton)}
                      onClick={startEdit}
                    >
                      {t('skillsEditAction')}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className={clsx(styles.actionButton, styles.secondaryButton)}
                    aria-pressed={skill.enabled}
                    onClick={() => toggleSkill(skill.id, !skill.enabled)}
                  >
                    {skill.enabled ? t('skillDisable') : t('skillEnable')}
                  </button>
                </>
              </div>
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
          </>
        )}
      </div>
    </div>
  )
}
