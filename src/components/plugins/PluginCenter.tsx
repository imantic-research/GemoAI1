import clsx from 'clsx'
import { useEffect, useMemo, useState } from 'react'
import { Search } from 'lucide-react'
import { useTranslate } from '../../i18n/index.js'
import { useIsMobile } from '../../app/viewport.js'
import { hydrateBuiltinSkillPrompts, toggleSkill, useIntegrations } from '../../services/integrations/store.js'
import { SkillIconTile } from './IconTile.js'
import { openPage } from '../../services/nav.js'
import { Switch } from '../base/Switch.js'
import { MobileHeader } from '../session/MobileHeader.js'
import styles from './PluginCenter.module.css'

const SKILL_SUMMARY_MAX = 200

/** وصف سطر واحد = أول سطر غير فارغ من نص المهارة (نفس مصدر التفعيل الحقيقي) */
const skillPromptSummary = (prompt: string): string => {
  const line = prompt
    .split('\n')
    .map((row) => row.trim())
    .find((row) => row.length > 0)
  if (!line) {
    return ''
  }
  return line.length > SKILL_SUMMARY_MAX ? `${line.slice(0, SKILL_SUMMARY_MAX).trimEnd()}…` : line
}

type SkillTab = 'all' | 'created' | 'personal' | 'builtin'

const SkillRow = ({ id }: { id: string }) => {
  const t = useTranslate()
  const skill = useIntegrations((state) => state.skills.find((entry) => entry.id === id))
  if (!skill) {
    return null
  }
  return (
    <div className={clsx(styles.row, styles.rowInteractive)}>
      <span className={styles.rowIcon}>
        <SkillIconTile size={34} />
      </span>
      {/* v0.6.1 design pass（用户命令 «لم ا اضغط علي اسم سكيلز مش علي زر اقدر ادخل صفحه»）:
          文本区整体是真按钮 —— 点名字/描述打开技能详情页（全文 + 操作条）。 */}
      <button
        type="button"
        className={styles.rowOpen}
        onClick={() => openPage('skill-detail', skill.id)}
        aria-label={t('skillOpenAria', { name: skill.name })}
        title={skill.name}
      >
        <span className={styles.rowText}>
          <span className={styles.rowName}>{skill.name}</span>
          <span className={styles.rowDesc}>{skillPromptSummary(skill.prompt)}</span>
        </span>
      </button>
      {/* 开关区：stopPropagation —— 点开关绝不触发进详情页（«صلح مشكله ضغط» 根修） */}
      <span className={styles.rowActions} onClick={(event) => event.stopPropagation()}>
        <Switch checked={skill.enabled} onChange={(value) => toggleSkill(id, value)} label={skill.name} />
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
  // الجولة 5: أجسام المهارات تُحمَّل عند فتح اللوحة فقط (لا شيء عند فتح Chat)
  useEffect(() => {
    void hydrateBuiltinSkillPrompts()
  }, [])

  const normalizedQuery = query.trim().toLowerCase()
  const visibleSkills = useMemo(
    () =>
      skills
        .filter(
          (skill) =>
            normalizedQuery.length === 0 ||
            skill.name.toLowerCase().includes(normalizedQuery) ||
            skill.prompt.toLowerCase().includes(normalizedQuery)
        )
        .filter((skill) =>
          tab === 'all'
            ? true
            : tab === 'created'
              ? skill.createdAt > 0 && !skill.builtIn
              : tab === 'personal'
                ? !skill.builtIn
                : skill.builtIn
        )
        .slice()
        .sort((a, b) => Number(b.enabled) - Number(a.enabled))
        .map((skill) => skill.id),
    [skills, normalizedQuery, tab]
  )

  const tabs: { id: SkillTab; label: string }[] = [
    { id: 'all', label: t('skillsTabAll') },
    { id: 'created', label: t('skillsTabCreated') },
    { id: 'personal', label: t('skillsTabPersonal') },
    { id: 'builtin', label: t('skillsTabBuiltin') },
  ]

  return (
    <div className={styles.container}>
      {isMobile ? <MobileHeader /> : null}
      <div className={clsx(styles.page, styles.skillsPage, 'motion-page')}>
        <div className={styles.topBar}>
          <span className={styles.topBarSpacer} aria-hidden />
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

        {visibleSkills.length === 0 ? (
          <div className={styles.empty}>
            {query.trim()
              ? t('skillsEmptyTitle')
              : tab === 'personal' || tab === 'created'
                ? t('skillsEmptyTab')
                : t('pluginsEmptySkills')}
          </div>
        ) : (
          <div className={styles.list}>
            {visibleSkills.map((id) => (
              <SkillRow key={id} id={id} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
