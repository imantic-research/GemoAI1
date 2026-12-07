import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  CheckIcon,
  ChevronDownIcon,
  BrainIcon,
  ZapIcon,
  ChevronRightIcon,
} from 'lucide-react'
import { useTranslate } from '../../i18n/index.js'
import {
  useProviders,
  setProviderDefaultModel,
  setModelEffort,
  useModelEfforts,
  getActiveModelId,
  getActiveModelInfo,
  GEMO_CLOUD_PROVIDER_ID,
} from '../../services/providers/store.js'
// v1.43.0（用户命令：مسارات Search/DeepThink/Thinking توحّدت في قائمة واحدة）：
// DeepThink（التفكير）+ Effort（القوة）كانا يعيشان في محدد النماذج القديم
// （components/settings/ModelSelector — أُزيل من الجذور هذا الإصدار）。
// الآن يُبنيان داخل قائمة المحدد العلوي الواحد — نظام واحد بلا مسارات مكررة.
import { supportsThinking, getSupportedEfforts, type EffortLevel } from '../../services/providers/capabilities.js'
import { setThinking, useSettings } from '../../services/settings.js'
import {
  anchoredFloatingStyle,
  useAnchoredPosition,
  useDismiss,
  type Side,
  type Align,
} from '../base/anchored.js'
import styles from './ModelSelectorTop.module.css'

/**
 * محدد النماذج العلوي (v1.43.0 إعادة بناء من الجذور بأسلوب Manus — الشاشة المرجعية):
 * - الكبسولة تنقلت إلى الجهة المقابلة بجوار السلايدبار (inline-start) — مثل
 *   «Manus 2.0 Lite ▾» أعلى يسار الواجهة المرجعية.
 * - البطاقة: صفوف نموذج (اسم + شارة قدرات + وصف رمادي + علامة ✓ مرسومة) بدون
 *   عنوان علوي — نظيفة مثل القائمة المرجعية؛ تنقّل كامل بلوحة المفاتيح
 *   (↑↓ / Enter / Esc) وحركة فتح ناعمة من الكبسولة مع احترام Reduced Motion.
 * - أسفل النماذج: فاصل ثم صف DeepThink الموحّد (مفتاح On/Off حقيقي يرسل
 *   thinking / reasoning_effort، معطّل بنص صادق إن لم يدعمه النموذج) وصف
 *   القوة (Effort: Auto / Minimal / Low / Medium / High — يظهر فقط عند ON
 *   وتأكيد الدعم من الخادم) — مسار التفكير كله في نظام واحد.
 */

const effortLabelKey = (level: EffortLevel) =>
  level === 'minimal'
    ? ('modelEffortMinimal' as const)
    : level === 'low'
      ? ('modelEffortLow' as const)
      : level === 'medium'
        ? ('modelEffortMedium' as const)
        : ('modelEffortHigh' as const)

/**
 * v1.48.2（用户命令 «تبع اختيار Reasoning effort رجع نفس تصميم تبع اول نسخه
 * عندك جيبها»）：Reasoning effort 回到第一版（v1.43.0）的原设计 —— 不再做
 * Segmented Control、不配档位图标、不加动态提示行：
 * - 触发行 = Brain/Zap 图标 + «Reasoning effort» 标题 + 纯文本当前档 + 右箭头；
 * - 展开面板 = 菜单内嵌的小卡（细边框圆角），竖排纯文字选项
 *   Auto / Minimal / Low / Medium / High，选中行品牌色加粗并带 ✓；
 * - 点击即提交并收起菜单 —— 与第一版逐像素同款交互。
 */
type MenuRow =
  | { kind: 'model'; id: string; name: string; tag: string; desc: string; index: number }
  | { kind: 'thinking' }
  | { kind: 'effort' }

export const ModelSelectorTop = () => {
  const t = useTranslate()
  const providers = useProviders((state) => state.providers)
  const activeId = useProviders((state) => state.activeId)
  const active = providers.find((item) => item.id === activeId)
  const effortMap = useModelEfforts((state) => state.map)
  const thinking = useSettings((state) => state.thinking)
  const [open, setOpen] = useState(false)
  const [highlight, setHighlight] = useState(0)
  // v1.48.3（用户命令 «تبع Reasoning effort تلك غير تصميمه و طريقه فتحها من جذور
  // تكون خارج صندوق افضل و انميشين فتح و حدث مسار نضامها»）：档位选择从根重做 ——
  // 不再是菜单内嵌展开小卡，而是真正的二级浮层（submenu）：点击 Reasoning effort
  // 行，档位卡以独立锚定浮层出现在菜单盒【外侧】（右侧挂载，空间不足自动翻左侧），
  // 带自己的开启动画（fade+scale）与独立键盘回路（↑↓ 选择 / Enter 提交 / Esc
  // 先关浮层再关菜单）。系统路径同步更新：独立的 anchored 定位 + 独立 dismiss，
  // 与 anchored.ts 的 submenu 侧挂语义（horizontalFrom=父菜单右缘）一致。
  const [effortOpen, setEffortOpen] = useState(false)
  const [effortHighlight, setEffortHighlight] = useState(0)
  const anchorRef = useRef<HTMLButtonElement | null>(null)
  const effortRowRef = useRef<HTMLButtonElement | null>(null)
  const { floatingRef, position } = useAnchoredPosition<HTMLButtonElement, HTMLDivElement>(open, {
    anchor: anchorRef,
    side: 'bottom' as Side,
    // v1.43.0: الكبسولة صارت على اليسار — البطاقة تنفتح محاذاة البداية
    // (تحت الكبسولة، لا تنقلب للجهة المقابلة عند حواف الشاشة).
    align: 'start' as Align,
    offset: 6,
    maxHeight: 440,
  })
  // 档位二级浮层：锚定在 effort 行右侧（horizontalFrom=菜单右缘，不压父菜单内容）
  const {
    floatingRef: effortFloatingRef,
    position: effortPosition,
  } = useAnchoredPosition<HTMLButtonElement, HTMLDivElement>(effortOpen, {
    anchor: effortRowRef,
    placement: 'right' as const,
    horizontalFrom: floatingRef,
    offset: 6,
  })
  // 菜单 dismiss 容忍档位浮层内的点击/按键；Esc 两级语义：先关浮层，再关菜单
  const effortOpenRef = useRef(false)
  effortOpenRef.current = effortOpen
  useDismiss(open, [anchorRef, floatingRef, effortFloatingRef], () => {
    if (effortOpenRef.current) {
      setEffortOpen(false)
      return
    }
    setOpen(false)
  })
  useDismiss(effortOpen, [effortRowRef, effortFloatingRef], () => setEffortOpen(false))
  if (!active) return null

  const isCloud = active.id === GEMO_CLOUD_PROVIDER_ID
  // v1.48.0（用户命令 «نضيف موديل كلاود فلار آخر @cf/mistralai/mistral-small-3.1-24b-instruct
  // يشتغل آخرين و يكون lite ضيفه معهم موحد»）: Gemo Lite 加入云端家族 —— 同一行设计、
  // 同一档位徽章语言（MAX 靛蓝 / Flash 琥珀 / Lite 青绿），排在列表最后（工作链末位）。
  // 服务端 /v1/models 同步返回该模型（worker models.ts 双保险），目录刷新不会抹掉。
  const models = isCloud
    ? [
        // v1.48.7（用户命令 «غير تسميه Gemo Max = Super Gemo and Gemo flash to
        // Gemo Free»）：canonical ids 改为 super-gemo / gemo-free；旧会话里
        // 持久的 gemo-max / gemo-flash 仍被 Worker 别名接受，目录刷新后统一。
        {
          id: 'super-gemo',
          name: t('modelGemoMaxName'),
          tag: t('modelGemoMaxTag'),
          desc: t('modelGemoMaxDesc'),
        },
        {
          id: 'gemo-free',
          name: t('modelGemoFlashName'),
          tag: t('modelGemoFlashTag'),
          desc: t('modelGemoFlashDesc'),
        },
        {
          id: 'gemo-lite',
          name: t('modelGemoLiteName'),
          tag: t('modelGemoLiteTag'),
          desc: t('modelGemoLiteDesc'),
        },
      ]
    : active.models
        .filter((model) => model.ready !== false)
        .slice(0, 8)
        .map((model) => ({ id: model.id, name: model.name, tag: '', desc: '' }))
  const currentId = getActiveModelId()
  // v1.48.7 改名兼容：旧持久 id（gemo-max / gemo-flash）映射到新 canonical
  // id 显示 —— Worker 端本就把旧 id 路由到同一 OpenRouter 链（models.ts 别名）。
  const displayId =
    currentId === 'gemo-max' ? 'super-gemo' : currentId === 'gemo-flash' ? 'gemo-free' : currentId
  const current = models.find((model) => model.id === displayId)

  // v1.43.0: قدرات التفكير/القوة للنموذج الحالي (المصدر نفسه الذي كان يقرأه
  // المحدد القديم — useModelCapabilities يتكفل بتحديث الرفض من الخادم).
  const currentModelMeta = getActiveModelInfo(currentId) ?? undefined
  const thinkingSupported = supportsThinking(active, currentModelMeta)
  const supportedEfforts = active && currentModelMeta ? getSupportedEfforts(active.id, currentModelMeta) : []
  const currentEffort = effortMap[`${active.id}::${currentId}`]
  const activeLevel =
    currentEffort !== undefined && supportedEfforts.includes(currentEffort) ? currentEffort : undefined

  /** صفوف اللوحة المسطّحة للتنقل بلوحة المفاتيح (نماذج + DeepThink + قوة) */
  const rows: MenuRow[] = [
    ...models.map((model, index): MenuRow => ({ kind: 'model', ...model, index })),
    { kind: 'thinking' },
    ...(thinking && thinkingSupported && supportedEfforts.length > 0 ? [{ kind: 'effort' as const }] : []),
  ]

  const closeMenu = () => {
    setOpen(false)
    setEffortOpen(false)
  }

  /** v1.48.3：档位选项扁平列表（Auto + 支持档位）—— 二级浮层键盘/点击共用 */
  const effortChoices: (EffortLevel | undefined)[] = [undefined, ...supportedEfforts]

  const selectEffort = (level: EffortLevel | undefined) => {
    setModelEffort(active.id, currentId, level)
    closeMenu()
    anchorRef.current?.focus()
  }

  const activateRow = (row: MenuRow) => {
    if (row.kind === 'model') {
      setProviderDefaultModel(active.id, row.id)
      closeMenu()
      anchorRef.current?.focus()
    } else if (row.kind === 'thinking') {
      if (thinkingSupported) {
        setThinking(!thinking)
      }
    } else {
      setEffortOpen((value) => !value)
    }
  }

  // v1.43.0: تنقّل موحّد على مستوى كل الصفوف (↑↓ / Enter / Esc) —
  // Enter على DeepThink يقلب المفتاح، وعلى القوة يفتح/يغلق الامتداد.
  const onMenuKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const delta = event.key === 'ArrowDown' ? 1 : -1
      setHighlight((value) => (value + delta + rows.length) % rows.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const row = rows[highlight]
      if (row) {
        activateRow(row)
      }
    } else if (event.key === 'Escape') {
      event.stopPropagation()
      closeMenu()
      anchorRef.current?.focus()
    }
  }

  // v1.48.3：二级浮层自己的键盘回路（↑↓ 选择 / Enter 提交 / Esc 只关浮层）
  const onEffortKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const delta = event.key === 'ArrowDown' ? 1 : -1
      setEffortHighlight((value) => (value + delta + effortChoices.length) % effortChoices.length)
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      const level = effortChoices[effortHighlight]
      selectEffort(level)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setEffortOpen(false)
      effortRowRef.current?.focus()
    }
  }

  useEffect(() => {
    if (open) {
      setHighlight(0)
      setEffortOpen(false)
    }
  }, [open])

  // 打开档位浮层时高亮起点 = 当前选中档（无选择 = Auto）
  useEffect(() => {
    if (effortOpen) {
      setEffortHighlight(Math.max(0, effortChoices.indexOf(activeLevel)))
    }
    // effortChoices / activeLevel 随开随取 —— 只在开合时重置
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effortOpen])

  return (
    <>
      <button
        type="button"
        ref={anchorRef}
        className={clsx(styles.trigger, open && styles.triggerOpen)}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {/* v1.48.0（用户命令 «زيلها — الأيقونة المحاطة بالأحمر في الصورة»）：v1.47 的
            发光模型图标已从根部移除 —— 触发器回归纯文字 + 箭头，同 Manus 参考位。 */}
        <span className={styles.triggerLabel}>{current?.name ?? active.name}</span>
        <ChevronDownIcon className={styles.chevron} aria-hidden />
      </button>
      {open
        ? createPortal(
            <div
              ref={(node) => {
                floatingRef.current = node
              }}
              className={styles.menu}
              style={anchoredFloatingStyle(position)}
              role="listbox"
              aria-label={t('modelSelectorLabel')}
              tabIndex={-1}
              onKeyDown={onMenuKeyDown}
            >
              {/* v1.43.0: بلا عنوان علوي — القائمة المرجعية تفتح بالنماذج مباشرة */
              /* v1.47.0: رأس قسم صغير بأحرف كبيرة (نقاء التطبيقات الحديثة) */}
              <div className={styles.menuSection} aria-hidden>{t('modelSectionModels')}</div>
              <div className={styles.menuList}>
                {rows.map((row, index) => {
                  if (row.kind === 'model') {
                    const selected = row.id === displayId
                    return (
                      <button
                        key={row.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        className={clsx(
                          styles.option,
                          selected && styles.optionSelected,
                          index === highlight && !selected && styles.optionHighlight
                        )}
                        onMouseEnter={() => setHighlight(index)}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => activateRow(row)}
                      >
                        <span className={styles.optionText}>
                          <span className={styles.optionHead}>
                            <span className={styles.optionName}>{row.name}</span>
                            {row.tag ? (
                              <span
                                className={clsx(
                                  styles.optionTag,
                                  (row.id === 'super-gemo' || row.id === 'gemo-max') && styles.optionTagMax,
                                  (row.id === 'gemo-free' || row.id === 'gemo-flash') && styles.optionTagFlash,
                                  row.id === 'gemo-lite' && styles.optionTagLite
                                )}
                              >
                                {row.tag}
                              </span>
                            ) : null}
                          </span>
                          {row.desc ? <span className={styles.optionDesc}>{row.desc}</span> : null}
                        </span>
                        <span className={clsx(styles.optionCheck, !selected && styles.optionCheckHidden)}>
                          <CheckIcon className={styles.checkDraw} aria-hidden />
                        </span>
                      </button>
                    )
                  }
                  if (row.kind === 'thinking') {
                    return (
                      <span key="thinking-sep">
                        <span className={styles.menuDivider} aria-hidden />
                        <button
                          type="button"
                          role="option"
                          aria-selected={thinking}
                          aria-disabled={!thinkingSupported}
                          className={clsx(
                            styles.option,
                            styles.optionCompact,
                            index === highlight && styles.optionHighlight
                          )}
                          onMouseEnter={() => setHighlight(index)}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => activateRow(row)}
                        >
                          <span className={styles.optionGlyph}>
                            <BrainIcon aria-hidden />
                          </span>
                          <span className={styles.optionText}>
                            <span className={styles.optionHead}>
                              <span className={styles.optionName}>{t('modelThinkingItem')}</span>
                            </span>
                            {!thinkingSupported ? (
                              <span className={styles.optionDesc}>{t('modelThinkingUnsupported')}</span>
                            ) : null}
                          </span>
                          <span
                            className={clsx(
                              styles.optionState,
                              thinking && thinkingSupported && styles.optionStateOn
                            )}
                          >
                            {!thinkingSupported ? '' : thinking ? t('thinkingStateOn') : t('thinkingStateOff')}
                          </span>
                        </button>
                      </span>
                    )
                  }
                  // effort row (kind === 'effort') — v1.48.3 二级浮层触发行：
                  // 行本身保持纯文本当前档 + 右箭头；点击在菜单盒【外侧】开档位浮层。
                  return (
                    <span key="effort-wrap">
                      <button
                        type="button"
                        ref={effortRowRef}
                        role="option"
                        aria-expanded={effortOpen}
                        className={clsx(
                          styles.option,
                          styles.optionCompact,
                          index === highlight && styles.optionHighlight,
                          effortOpen && styles.optionEffortOpen
                        )}
                        onMouseEnter={() => setHighlight(index)}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => activateRow(row)}
                      >
                        <span className={styles.optionGlyph}>
                          <ZapIcon aria-hidden />
                        </span>
                        <span className={styles.optionText}>
                          <span className={styles.optionHead}>
                            <span className={styles.optionName}>{t('modelEffortLabel')}</span>
                          </span>
                        </span>
                        <span className={styles.optionState}>
                          {activeLevel !== undefined ? t(effortLabelKey(activeLevel)) : t('modelEffortAuto')}
                          <ChevronRightIcon className={clsx(styles.effortChevron, effortOpen && styles.effortChevronOpen)} aria-hidden />
                        </span>
                      </button>
                    </span>
                  )
                })}
              </div>
            </div>,
            document.body,
          )
        : null}
      {/* v1.48.3：档位二级浮层 —— 菜单盒外侧独立锚定卡（submenu 侧挂：
          锚点 = effort 行，水平基准 = 菜单右缘，右侧放不下自动翻左侧）。
          自带开启动画 + 独立键盘回路；选中即提交并整体收起（与第一版契约同）。 */}
      {open && effortOpen && active && currentId
        ? createPortal(
            <div
              ref={(node) => {
                effortFloatingRef.current = node
                // v1.48.3：打开即聚焦 —— 二级浮层键盘回路（↑↓ / Enter / Esc）立即生效
                if (node && !node.contains(document.activeElement)) {
                  node.focus()
                }
              }}
              className={styles.effortPopover}
              style={anchoredFloatingStyle(effortPosition)}
              role="radiogroup"
              aria-label={t('modelEffortLabel')}
              tabIndex={-1}
              onKeyDown={onEffortKeyDown}
            >
              {effortChoices.map((level, choiceIndex) => (
                <button
                  key={level ?? 'auto'}
                  type="button"
                  role="radio"
                  aria-checked={activeLevel === level}
                  className={clsx(
                    styles.effortOption,
                    activeLevel === level && styles.effortOptionSelected,
                    choiceIndex === effortHighlight && styles.effortOptionHighlight
                  )}
                  onMouseEnter={() => setEffortHighlight(choiceIndex)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => selectEffort(level)}
                >
                  {level === undefined ? t('modelEffortAuto') : t(effortLabelKey(level))}
                  {activeLevel === level ? <CheckIcon size={14} aria-hidden /> : null}
                </button>
              ))}
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
