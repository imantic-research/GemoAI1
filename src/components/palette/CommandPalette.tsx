import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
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
// v1.57.0：贴齐发送框 —— 面板打开时读取 Composer 真实矩形（同宽同缘、贴其上缘）
import { getComposerRect } from '../chatInput/composerAnchor.js'
import styles from './CommandPalette.module.css'

/**
 * 命令面板：Ctrl/⌘+K 呼出，聚合新会话、设置各分组、通知、主题、侧栏、
 * 服务商切换与提示词插入。↑↓ 选择、Enter 执行、Esc 关闭。
 */

type Action = {
  id: string
  group: TranslationKey
  icon: ReactNode
  label: string
  hint?: string
  run: () => void
}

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

  // 全局快捷键：Ctrl/⌘+K 开关面板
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

  // 打开时重置搜索；Esc 关闭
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
      { id: 'memory', label: t('paletteOpenSettingsMemory'), icon: <IconSparkOutline16 /> },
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
          // v1.1.1 通知事件化：切换服务商是普通 UI 操作，不是有意义的系统事件 ——
          // 不再写入通知中心（旧实现在每次切换后推送 notificationProviderSwitched）。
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

  const keyword = query.trim().toLowerCase()
  const filtered = keyword
    ? actions.filter(
        (action) =>
          action.label.toLowerCase().includes(keyword) ||
          t(action.group).toLowerCase().includes(keyword)
      )
    : actions

  // 过滤结果变化后回到首项
  useEffect(() => {
    setActiveIndex(0)
  }, [keyword])

  // 活动项保持在可视区域内
  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-index='${activeIndex}']`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex])

  if (!open) {
    return null
  }

  const runActive = () => {
    const action = filtered[activeIndex]
    if (action) {
      closePalette()
      action.run()
    }
  }

  let lastGroup: TranslationKey | null = null

  // v1.57.0（用户规格 «تفتح على صندوق نفس مقاس صندوق ارسال»）：命令面板与 @ 工具
  // 面板同一锚定语言 —— 贴在发送框正上方、与发送框同宽同缘（固定定位，视口内
  // 夹紧）；没有 Composer 的界面回退旧的居中浮层（零破坏）。锚定后不设
  // margin-top，动画从自身位置升起。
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
      className={styles.overlay}
      style={anchored ? { alignItems: 'flex-end', justifyContent: 'center' } : undefined}
      onMouseDown={(event) => event.target === event.currentTarget && closePalette()}
    >
      <div
        className={clsx(styles.panel, anchored && styles.panelAnchored)}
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
            filtered.map((action, index) => {
              const header =
                action.group !== lastGroup ? (
                  <div key={`group-${action.group}`} className={styles.groupLabel}>
                    {t(action.group)}
                  </div>
                ) : null
              lastGroup = action.group
              return (
                <Fragment key={action.id}>
                  {header}
                  <button
                    type="button"
                    data-index={index}
                    className={
                      index === activeIndex ? `${styles.item} ${styles.active}` : styles.item
                    }
                    onMouseMove={() => setActiveIndex(index)}
                    onClick={() => {
                      closePalette()
                      action.run()
                    }}
                  >
                    <span className={styles.itemIcon}>{action.icon}</span>
                    <span className={styles.itemLabel}>{action.label}</span>
                    {action.hint ? <span className={styles.itemHint}>{action.hint}</span> : null}
                  </button>
                </Fragment>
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
