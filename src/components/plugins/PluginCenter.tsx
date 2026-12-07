import clsx from 'clsx'
import { useMemo, useState } from 'react'
import { Search } from 'lucide-react'
import { useTranslate } from '../../i18n/index.js'
import { useIsMobile } from '../../app/viewport.js'
import { toggleSkill, useIntegrations } from '../../services/integrations/store.js'
import { SkillIconTile, skillGlyphOf } from './IconTile.js'
import { Switch } from '../base/Switch.js'
import { MobileHeader } from '../session/MobileHeader.js'
import styles from './PluginCenter.module.css'

/**
 * Skills Center（v1.56.0 — إعادة واجهة من الجذور على المرجع «صورة 2»）：
 *
 * المراجع: عنوان مركزي «Skills» + زر بحث دائري على اليمين، ثم شريط تبويبات
 * (All / Personal / Built-in)، ثم قائمة صفوف مسطّحة: أيقونة + اسم + وصف سطر
 * واحد + مفتاح تشغيل/إيقاف على الطرف. لا شبكة كروت، لا ملخصات مكرّرة، لا
 * عناوين فرعية — نفس إيقاع الصفحة المرجعية.
 *
 * الملاحظة الصادقة: التبويبين «Shared with me» و«Workspace» في المرجع لا
 * يقابلهما مصدر بيانات في هذا المشروع بعد؛ لم يُضافا كواجهة فارغة مزيّفة.
 */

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
  const skill = useIntegrations((state) => state.skills.find((entry) => entry.id === id))
  if (!skill) {
    return null
  }
  return (
    <div className={styles.row}>
      <span className={styles.rowIcon}>
        <SkillIconTile glyph={skillGlyphOf(skill.id)} size={34} />
      </span>
      <span className={styles.rowText}>
        <span className={styles.rowName}>{skill.name}</span>
        <span className={styles.rowDesc}>{skillPromptSummary(skill.prompt)}</span>
      </span>
      <span className={styles.rowActions}>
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
    // v1.57.0（用户命令 «زيلها Created»）：参考图筛选行加 «Created» —— 本工作区
    // 真实创建过的技能（skill_save 落库、createdAt > 0、非内置）。空分组如实显示
    // 空态文案，绝不拿内置技能充数。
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
