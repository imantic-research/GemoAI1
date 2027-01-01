import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import clsx from 'clsx'
import {
  IconBellOutline16,
  IconChartOutline16,
  IconDataOutline16,
  IconDarkOutline16,
  IconFollowsystemOutline16,
  IconLightOutline16,
  IconModelOutline16,
  IconPaletteOutline16,
  IconPanelLeftOutline16,
  IconPlusOutline16,
  IconSearchOutline16,
  IconServerOutline16,
  IconSettingsOutline16,
  IconSparkOutline16,
  IconThinkOutline16,
  IconUserOutline16,
} from '../base/icons.js'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { newChat, useChatStore } from '../../services/chat/store/index.js'
import { setDraftText } from '../../services/chat/drafts.js'
import {
  setSiderCollapsed,
  setThemePreference,
  useSettings,
  type ThemePreference,
} from '../../services/settings.js'
import { setActiveProvider, useProviders } from '../../services/providers/store.js'
import { usePrompts } from '../../services/prompts/store.js'
import { openNotifications } from '../../services/notifications/store.js'
import { showToast } from '../base/toastState.js'
import { openSettings } from '../settings/settingsDialogState.js'
import { closePalette, togglePalette, useCommandPalette } from './paletteState.js'
import { getComposerRect } from '../chatInput/composerAnchor.js'
import { fuzzyMatch, highlightParts, type MatchRange } from '../../services/search/fuzzyMatch.js'
import styles from './CommandPalette.module.css'

type Action = {
  id: string
  group: TranslationKey
  icon: ReactNode
  label: string
  hint?: string
  run: () => void
}

/** Matches the exit animation duration in CommandPalette.module.css. */
const PALETTE_EXIT_MS = 140
/** Wave delay per row while the palette opens; later rows share the last step. */
const ROW_WAVE_MAX = 9

export const CommandPalette = () => {
  const t = useTranslate()
  const open = useCommandPalette((state) => state.open)
  const themePreference = useSettings((state) => state.themePreference)
  const siderCollapsed = useSettings((state) => state.siderCollapsed)
  const providers = useProviders((state) => state.providers)
  const activeProviderId = useProviders((state) => state.activeId)
  const prompts = usePrompts((state) => state.items)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  /* v3.8.0 — خروج بحركة: اللوحة تبقى مثبتة 140ms بعد إغلاق المتجر وتلعب
     palette-out ثم تُفكك؛ الفتح يعيد ضبط الحالة فوراً. */
  const [mounted, setMounted] = useState(open)
  const [closing, setClosing] = useState(false)
  /* موجة دخول الصفوف تعمل في أول لحظة من الفتح فقط، فلا تعيد الحركة عند كل حرف. */
  const [entering, setEntering] = useState(false)

  useEffect(() => {
    if (open) {
      setMounted(true)
      setClosing(false)
      setEntering(true)
      const timer = window.setTimeout(() => setEntering(false), 420)
      return () => window.clearTimeout(timer)
    }
    setEntering(false)
    setClosing(true)
    const timer = window.setTimeout(() => {
      setMounted(false)
      setClosing(false)
    }, PALETTE_EXIT_MS)
    return () => window.clearTimeout(timer)
  }, [open])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        togglePalette()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  useEffect(() => {
    if (!open) {
      return
    }
    setQuery('')
    setActiveIndex(0)
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closePalette()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open])

  const actions = useMemo<Action[]>(() => {
    const list: Action[] = [
      {
        id: 'new-chat',
        group: 'paletteGroupChat',
        icon: <IconPlusOutline16 />,
        label: t('paletteNewChat'),
        run: () => newChat(),
      },
    ]
    const settingsSections: { id: string; label: string; icon: ReactNode }[] = [
      { id: 'general', label: t('paletteOpenSettingsGeneral'), icon: <IconSettingsOutline16 /> },
      { id: 'profile', label: t('paletteOpenSettingsProfile'), icon: <IconUserOutline16 /> },
      { id: 'providers', label: t('paletteOpenSettingsProviders'), icon: <IconServerOutline16 /> },
      {
        id: 'appearance',
        label: t('paletteOpenSettingsAppearance'),
        icon: <IconPaletteOutline16 />,
      },
      // v2.6 — أيقونة الذاكرة كانت «بريق» (Sparkles) وهي أيقونة المهارات؛
      // صارت الدماغ نفسه، نفس أيقونة الإعدادات وقائمة الحساب (نظام واحد).
      { id: 'memory', label: t('paletteOpenSettingsMemory'), icon: <IconThinkOutline16 /> },
      { id: 'usage', label: t('paletteOpenSettingsUsage'), icon: <IconChartOutline16 /> },
      { id: 'data', label: t('paletteOpenSettingsData'), icon: <IconDataOutline16 /> },
    ]
    for (const section of settingsSections) {
      list.push({
        id: `settings-${section.id}`,
        group: 'paletteGroupNavigate',
        icon: section.icon,
        label: section.label,
        run: () => openSettings(section.id as Parameters<typeof openSettings>[0]),
      })
    }
    list.push({
      id: 'notifications',
      group: 'paletteGroupNavigate',
      icon: <IconBellOutline16 />,
      label: t('paletteOpenNotifications'),
      run: () => openNotifications(),
    })
    list.push({
      id: 'toggle-sidebar',
      group: 'paletteGroupNavigate',
      icon: <IconPanelLeftOutline16 />,
      label: t(siderCollapsed ? 'paletteExpandSidebar' : 'paletteCollapseSidebar'),
      run: () => setSiderCollapsed(!siderCollapsed),
    })

    const themes: { value: ThemePreference; label: string; icon: ReactNode }[] = [
      { value: 'light', label: t('paletteThemeLight'), icon: <IconLightOutline16 /> },
      { value: 'dark', label: t('paletteThemeDark'), icon: <IconDarkOutline16 /> },
      { value: 'system', label: t('paletteThemeSystem'), icon: <IconFollowsystemOutline16 /> },
    ]
    for (const theme of themes) {
      list.push({
        id: `theme-${theme.value}`,
        group: 'paletteGroupAppearance',
        icon: theme.icon,
        label: theme.label,
        hint: themePreference === theme.value ? t('paletteCurrentHint') : undefined,
        run: () => setThemePreference(theme.value),
      })
    }

    for (const provider of providers.filter((item) => item.id !== activeProviderId)) {
      list.push({
        id: `provider-${provider.id}`,
        group: 'paletteGroupProviders',
        icon: <IconModelOutline16 />,
        label: t('paletteSwitchProvider', { name: provider.name }),
        run: () => {
          setActiveProvider(provider.id)
        },
      })
    }

    for (const item of prompts) {
      list.push({
        id: `prompt-${item.id}`,
        group: 'paletteGroupPrompts',
        icon: <IconSparkOutline16 />,
        label: t('paletteInsertPrompt', { name: item.name }),
        run: () => {
          setDraftText(useChatStore.getState().activeId, item.content)
          showToast({ key: 'promptInsertedToast', params: { name: item.name } })
        },
      })
    }
    return list
  }, [t, siderCollapsed, themePreference, providers, activeProviderId, prompts])

  /* v3.8.0 — البحث بالنواة الغامضة الموحدة (fuzzyMatch): مطابقة بالكلمة/
     البادئة/التسلسل مع تطبيع عربي ولاتيني، وترتيب بالنتيجة؛ اسم المجموعة
     يُبحث أيضاً (كتابة «appearance» تصل إلى إعدادات المظهر) بدرجة أدنى،
     وتمييز الحروف المطابقة يظهر على التسمية نفسها. */
  const keyword = query.trim()
  const filtered = useMemo(() => {
    if (!keyword) {
      return actions.map((action) => ({ action, ranges: [] as MatchRange[], groupHit: false }))
    }
    const byLabel = new Map<string, MatchRange[]>()
    const scored = actions.map((action, index) => {
      const labelMatch = fuzzyMatch(keyword, action.label)
      if (labelMatch) {
        byLabel.set(action.id, labelMatch.ranges)
        return { action, index, score: labelMatch.score, groupHit: false }
      }
      const groupMatch = fuzzyMatch(keyword, t(action.group))
      return groupMatch
        ? { action, index, score: Math.max(0, groupMatch.score - 18), groupHit: true }
        : null
    })
    return scored
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .map((entry) => ({
        action: entry.action,
        ranges: byLabel.get(entry.action.id) ?? [],
        groupHit: entry.groupHit,
      }))
  }, [keyword, actions, t])

  const rowWave = (index: number) =>
    ({ ['--row-index' as string]: Math.min(index, ROW_WAVE_MAX) }) as React.CSSProperties

  useEffect(() => {
    setActiveIndex(0)
  }, [keyword])

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-index='${activeIndex}']`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex])

  if (!mounted) {
    return null
  }

  const runActive = () => {
    const action = filtered[activeIndex]?.action
    if (action) {
      closePalette()
      action.run()
    }
  }

  let lastGroup: TranslationKey | null = null

  const composerBox = getComposerRect()
  const anchored =
    composerBox !== null &&
    composerBox.width >= 320 &&
    composerBox.top > 120 &&
    composerBox.bottom < window.innerHeight
  const anchoredStyle = anchored
    ? {
        position: 'fixed' as const,
        left: Math.max(8, Math.min(composerBox!.left, window.innerWidth - composerBox!.width - 8)),
        width: composerBox!.width,
        bottom: Math.max(8, window.innerHeight - composerBox!.top + 8),
        maxHeight: Math.max(280, composerBox!.top - 24),
      }
    : undefined

  return createPortal(
    <div
      className={clsx(styles.overlay, closing && styles.overlayClosing)}
      style={anchored ? { alignItems: 'flex-end', justifyContent: 'center' } : undefined}
      onMouseDown={(event) => event.target === event.currentTarget && closePalette()}
    >
      <div
        className={clsx(
          styles.panel,
          anchored && styles.panelAnchored,
          entering && styles.panelEntering,
          closing && styles.panelClosing
        )}
        style={anchoredStyle}
        role="dialog"
        aria-modal="true"
        aria-label={t('paletteTitle')}
>
        <div className={styles.searchRow}>
          <span className={styles.searchIcon}>
            <IconSearchOutline16 />
          </span>
          <input
            className={styles.search}
            placeholder={t('paletteSearchPlaceholder')}
            value={query}
            autoFocus
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setActiveIndex((index) => Math.min(index + 1, filtered.length - 1))
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                setActiveIndex((index) => Math.max(index - 1, 0))
              } else if (event.key === 'Enter') {
                event.preventDefault()
                runActive()
              }
            }}
          />
        </div>
        <div className={styles.list} ref={listRef}>
          {filtered.length === 0 ? (
            <div className={styles.empty}>{t('paletteEmpty')}</div>
          ) : (
            filtered.map(({ action, ranges, groupHit }, index) => {
              /* بلا استعلام: صفوف مجمّعة بعناوينها كما كانت. مع استعلام: ترتيب
                 بالنتيجة، فتظهر المجموعة تلميحاً على يمين الصف بدل تكرار العناوين. */
              const header =
                !keyword && action.group !== lastGroup ? (
                  <div key={`group-${action.group}`} className={styles.groupLabel} style={rowWave(index)}>
                    {t(action.group)}
                  </div>
                ) : null
              lastGroup = action.group
              return (
                <div key={action.id} className={styles.itemWrap}>
                  {header}
                  <button
                    type="button"
                    data-index={index}
                    style={rowWave(index)}
                    className={clsx(styles.item, index === activeIndex && styles.active)}
                    onMouseMove={() => setActiveIndex(index)}
                    onClick={() => {
                      closePalette()
                      action.run()
                    }}
                  >
                    <span className={styles.itemIcon}>{action.icon}</span>
                    <span className={styles.itemLabel}>
                      {ranges.length > 0
                        ? highlightParts(action.label, ranges).map((part, partIndex) =>
                            part.match ? (
                              <mark key={partIndex} className={styles.itemMark}>
                                {part.text}
                              </mark>
                            ) : (
                              <span key={partIndex}>{part.text}</span>
                            )
                          )
                        : action.label}
                    </span>
                    {action.hint ? (
                      <span className={styles.itemHint}>{action.hint}</span>
                    ) : keyword ? (
                      <span className={clsx(styles.itemHint, groupHit && styles.itemHintGroup)}>
                        {t(action.group)}
                      </span>
                    ) : null}
                  </button>
                </div>
              )
            })
          )}
        </div>
        <div className={styles.footer}>
          <span>
            <span className={styles.key}>↑↓</span>
            {t('paletteFooterNavigate')}
          </span>
          <span>
            <span className={styles.key}>Enter</span>
            {t('paletteFooterSelect')}
          </span>
          <span>
            <span className={styles.key}>Esc</span>
            {t('paletteFooterClose')}
          </span>
        </div>
      </div>
    </div>,
    document.body
  )
}
