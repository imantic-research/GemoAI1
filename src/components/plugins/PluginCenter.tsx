import clsx from 'clsx'
import { useMemo, useState } from 'react'
import { Search, Sparkles, Trash2, ArrowLeft } from '../base/lucideMood.js'
import { useTranslate } from '../../i18n/index.js'
import { useIsMobile } from '../../app/viewport.js'
import { toggleSkill, useIntegrations } from '../../services/integrations/store.js'
import { removeSkill as removeBankSkill, useSkillBank } from '../../services/tools/skills.js'
import { SkillIconTile } from './IconTile.js'
import { backToChat, openPage } from '../../services/nav.js'
import { Switch } from '../base/Switch.js'
import { MobileHeader } from '../session/MobileHeader.js'
import styles from './PluginCenter.module.css'

const SKILL_SUMMARY_MAX = 200

/** وصف سطر واحد = الوصف الرسمي للمهارة، وإلا أول سطر غير فارغ من نصها */
const skillPromptSummary = (description: string | undefined, prompt: string): string => {
  const source = (description ?? '').trim() || prompt
  const line = source
    .split('\n')
    .map((row) => row.trim())
    .find((row) => row.length > 0)
  if (!line) {
    return ''
  }
  return line.length > SKILL_SUMMARY_MAX ? `${line.slice(0, SKILL_SUMMARY_MAX).trimEnd()}…` : line
}

type SkillTab = 'all' | 'personal' | 'builtin' | 'bank'

const SkillRow = ({ id }: { id: string }) => {
  const t = useTranslate()
  const skill = useIntegrations((state) => state.skills.find((entry) => entry.id === id))
  if (!skill) {
    return null
  }
  return (
    <div className={clsx(styles.row, styles.rowInteractive)}>
      {/* v2.6 — الأيقونة داخل زر الفتح نفسه: الضغط على القارورة أو الاسم أو
          الوصف يفتح الصفحة (كانت الأيقونة ميتة على الهاتف). */}
      <button
        type="button"
        className={styles.rowOpen}
        onClick={() => openPage('skill-detail', skill.id)}
        aria-label={t('skillOpenAria', { name: skill.name })}
        title={skill.name}
      >
        <span className={styles.rowIcon}>
          <SkillIconTile size={36} />
        </span>
        <span className={styles.rowText}>
          <span className={styles.rowName}>{skill.name}</span>
          <span className={styles.rowDesc}>{skillPromptSummary(skill.description, skill.prompt)}</span>
        </span>
      </button>
      {/* 开关区：stopPropagation —— 点开关绝不触发进详情页；v0.7.1: مفتاح
          أخضر (طراز المرجع) بدل الأزرق */}
      <span className={styles.rowActions} onClick={(event) => event.stopPropagation()}>
        <Switch
          tone="green"
          checked={skill.enabled}
          onChange={(value) => toggleSkill(id, value)}
          label={skill.name}
        />
      </span>
    </div>
  )
}

/** v0.7.0 (P0.3) — Bank: المهارات المتعلَّمة تلقائياً من المحادثات، مرئية في نفس
 *  مركز المهارات (نظام واحد)، مع حذف فردي لكل خطة. */
const BankRow = ({ id }: { id: string }) => {
  const t = useTranslate()
  const skill = useSkillBank((state) => state.skills.find((entry) => entry.id === id))
  if (!skill) {
    return null
  }
  const uses = skill.uses > 0 ? ` · ${t('skillsBankUses', { count: skill.uses })}` : ''
  return (
    <div className={clsx(styles.row, styles.rowInteractive)}>
      <button
        type="button"
        className={styles.rowOpen}
        onClick={() => openPage('skill-detail', `bank:${skill.id}`)}
        aria-label={t('skillOpenAria', { name: skill.name })}
        title={skill.name}
      >
        <span className={styles.rowIcon}>
          <SkillIconTile size={36} />
        </span>
        <span className={styles.rowText}>
          <span className={styles.rowName}>
            {skill.name}
            <span className={styles.bankBadge}>
              <Sparkles size={11} aria-hidden />
              {t('skillsBankBadge')}
            </span>
          </span>
          <span className={styles.rowDesc}>
            {skill.description}
            {uses ? <span className={styles.bankMeta}>{uses}</span> : null}
          </span>
        </span>
      </button>
      <span className={styles.rowActions} onClick={(event) => event.stopPropagation()}>
        <button
          type="button"
          className={styles.bankDelete}
          aria-label={t('skillsBankDeleteAria', { name: skill.name })}
          title={t('skillsBankDeleteAria', { name: skill.name })}
          onClick={() => removeBankSkill(skill.id)}
        >
          <Trash2 size={15} aria-hidden />
        </button>
      </span>
    </div>
  )
}

export const PluginCenter = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const [query, setQuery] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [tab, setTab] = useState<SkillTab>('all')
  const skills = useIntegrations((state) => state.skills)
  const bankSkills = useSkillBank((state) => state.skills)

  const normalizedQuery = query.trim().toLowerCase()
  const visibleSkills = useMemo(
    () =>
      skills
        .filter(
          (skill) =>
            normalizedQuery.length === 0 ||
            skill.name.toLowerCase().includes(normalizedQuery) ||
            (skill.description ?? '').toLowerCase().includes(normalizedQuery) ||
            skill.prompt.toLowerCase().includes(normalizedQuery)
        )
        .filter((skill) => (tab === 'all' ? true : tab === 'personal' ? !skill.builtIn : skill.builtIn))
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((skill) => skill.id),
    [skills, normalizedQuery, tab]
  )

  const visibleBank = useMemo(
    () =>
      tab === 'bank' || tab === 'all'
        ? bankSkills
            .filter(
              (skill) =>
                normalizedQuery.length === 0 ||
                skill.name.toLowerCase().includes(normalizedQuery) ||
                skill.description.toLowerCase().includes(normalizedQuery)
            )
            .map((skill) => skill.id)
        : [],
    [bankSkills, normalizedQuery, tab]
  )

  const tabs: { id: SkillTab; label: string }[] = [
    { id: 'all', label: t('skillsTabAll') },
    { id: 'personal', label: t('skillsTabPersonal') },
    { id: 'bank', label: t('skillsTabBank') },
    { id: 'builtin', label: t('skillsTabBuiltin') },
  ]

  return (
    <div className={styles.container}>
      {isMobile ? <MobileHeader /> : null}
      <div className={clsx(styles.page, styles.skillsPage, 'motion-page')}>
        <div className={styles.topBar}>
          {/* v0.7.1 (أمر «اعمل مثل صورة هذه 100%») — سهم رجوع حقيقي في أول
              الصفحة مثل المرجع: يعود لمساحة المحادثة */}
          <button
            type="button"
            className={styles.backButton}
            aria-label={t('skillsBackToChat')}
            onClick={backToChat}
          >
            <ArrowLeft size={18} aria-hidden />
          </button>
          <h1 className={styles.titleCentered}>{t('skillsCenterTitle')}</h1>
          <div className={styles.searchWrap}>
            {searchOpen ? (
              <div className={styles.search}>
                <Search size={14} aria-hidden />
                <input
                  type="text"
                  autoFocus
                  className={styles.searchInput}
                  placeholder={t('skillsSearchPlaceholder')}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onBlur={() => {
                    if (!query.trim()) {
                      setSearchOpen(false)
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      setQuery('')
                      setSearchOpen(false)
                    }
                  }}
                />
              </div>
            ) : (
              <button
                type="button"
                className={styles.searchCircle}
                aria-label={t('skillsSearchPlaceholder')}
                onClick={() => setSearchOpen(true)}
              >
                <Search size={16} aria-hidden />
              </button>
            )}
          </div>
        </div>

        <div className={styles.tabBar} role="tablist" aria-label={t('skillsTabSkills')}>
          {tabs.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={tab === entry.id}
              className={clsx(styles.tabChip, tab === entry.id && styles.tabChipActive)}
              onClick={() => setTab(entry.id)}
            >
              {entry.label}
            </button>
          ))}
        </div>

        {tab === 'bank' ? (
          visibleBank.length === 0 ? (
            <div className={styles.empty}>{t('skillsBankEmpty')}</div>
          ) : (
            <div className={styles.list}>
              {visibleBank.map((id) => (
                <BankRow key={id} id={id} />
              ))}
            </div>
          )
        ) : visibleSkills.length === 0 && visibleBank.length === 0 ? (
          <div className={styles.empty}>
            {query.trim()
              ? t('skillsEmptyTitle')
              : tab === 'personal'
                ? t('skillsEmptyTab')
                : t('pluginsEmptySkills')}
          </div>
        ) : (
          <div className={styles.list}>
            {visibleSkills.map((id) => (
              <SkillRow key={id} id={id} />
            ))}
            {tab === 'all' && visibleBank.length > 0 ? (
              <>
                <div className={styles.bankSectionLabel}>{t('skillsBankSection')}</div>
                {visibleBank.map((id) => (
                  <BankRow key={id} id={id} />
                ))}
              </>
            ) : null}
          </div>
        )}
      </div>
    </div>
  )
}
