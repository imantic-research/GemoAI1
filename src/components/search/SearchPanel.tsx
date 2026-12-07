import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Globe } from 'lucide-react'
import { IconCloseOutline16 } from '../base/icons.js'
import { IconButton } from '../base/IconButton.js'
import { PanelResizeHandle } from '../base/PanelResizeHandle.js'
import { usePanelResize } from '../base/panelResize.js'
import { useIsMobile } from '../../app/viewport.js'
import { closeSearchPanel, useSearchPanel } from './searchPanelState.js'
import { SourceCard } from './SourceCard.js'
import { siteNameFromUrl } from '../../utils/siteName.js'
import type { Source } from '../../services/chat/view.js'
import styles from './SearchPanel.module.css'

/**
 * Search Panel（v1.46.0 · Qwen Web UI search 同款侧滑滑轨 —— 用户命令
 * «لما يبحث يصير نفس فكرة preview لكن يظهر سلايدر جانبي نفس فكرة Qwen»）：
 * - 顶部：来源计数徽标 + 左右翻页箭头（桌面）；
 * - 滑轨：来源「网页卡」横向 scroll-snap（触屏直滑，桌面箭头/滚轮），每张卡
 *   favicon + 站点名 + 标题 + 摘要 + 打开按钮 —— Qwen search 卡片同构；
 * - 下方保留完整来源列表（SourceCard）—— 详情不丢，滑轨是入口。
 */

const PAGE_LABELS = (url: string): string => siteNameFromUrl(url)

/** 滑轨单卡：站点身份行 + 标题 + 摘要 + 打开整页（Qwen search 卡片同构） */
const SliderCard = ({ source }: { source: Source }) => {
  const t = useTranslate()
  const icon = source.siteIcon
  return (
    <a
      className={styles.slideCard}
      href={source.url}
      target="_blank"
      rel="noreferrer"
      aria-label={`${source.siteName || PAGE_LABELS(source.url)} — ${source.title}`}
      title={source.url}
    >
      <div className={styles.slideCardHead}>
        {icon ? (
          <img
            className={styles.slideCardIcon}
            src={icon}
            alt=""
            loading="lazy"
            onError={(event) => {
              event.currentTarget.style.visibility = 'hidden'
            }}
          />
        ) : (
          <span className={styles.slideCardIconFallback}>
            <Globe size={13} strokeWidth={1.8} aria-hidden />
          </span>
        )}
        <span className={styles.slideCardSite}>{source.siteName || PAGE_LABELS(source.url)}</span>
        <span className={styles.slideCardOpen}>{t('sourceCardOpen')}</span>
      </div>
      <div className={styles.slideCardTitle}>{source.title}</div>
      {source.snippet ? <div className={styles.slideCardSnippet}>{source.snippet}</div> : null}
    </a>
  )
}

export const SearchPanel = () => {
  const t = useTranslate()
  const entry = useSearchPanel((state) => state.entry)
  const sources = useSearchPanel((state) => state.sources)
  // v9.6.1 Resizable Panels：与 Artifacts 面板同款左缘把手
  const isMobile = useIsMobile()
  const { width, dragging, onHandlePointerDown, resetWidth, nudgeWidth } = usePanelResize(
    'gemocode:panel-width-search',
    390
  )
  // v1.46.0：滑轨翻页 —— scroll-snap 容器按卡宽步进
  const trackRef = useRef<HTMLDivElement | null>(null)
  const [canPrev, setCanPrev] = useState(false)
  const [canNext, setCanNext] = useState(false)

  useEffect(() => {
    const track = trackRef.current
    if (!track) {
      return
    }
    const update = () => {
      setCanPrev(track.scrollLeft > 4)
      setCanNext(track.scrollLeft + track.clientWidth < track.scrollWidth - 4)
    }
    update()
    track.addEventListener('scroll', update, { passive: true })
    return () => track.removeEventListener('scroll', update)
  }, [sources.length, entry])

  const slideBy = (direction: 1 | -1) => {
    const track = trackRef.current
    if (!track) {
      return
    }
    const card = track.querySelector<HTMLElement>(`.${styles.slideCard}`)
    const step = (card?.offsetWidth ?? 240) + 12
    track.scrollBy({ left: direction * step * (direction > 0 ? 1 : 1), behavior: 'smooth' })
  }

  if (!entry) {
    return null
  }
  return (
    <aside
      className={clsx(styles.panel, dragging && styles.panelResizing)}
      style={isMobile ? undefined : { width, maxWidth: 'none' }}
    >
      {!isMobile ? (
        <PanelResizeHandle
          dragging={dragging}
          onPointerDown={onHandlePointerDown}
          onReset={resetWidth}
          onNudge={nudgeWidth}
        />
      ) : null}
      <div className={styles.header}>
        <div role="heading" className={styles.title}>
          {t('searchResult')}
        </div>
        {sources.length > 0 ? (
          <span className={styles.countChip}>{t('searchSourcesCount', { count: sources.length })}</span>
        ) : null}
        <IconButton
          icon={<IconCloseOutline16 />}
          aria-label={t('close')}
          onClick={closeSearchPanel}
        />
      </div>
      {sources.length > 0 ? (
        <div className={styles.sliderZone}>
          <div className={styles.sliderTrack} ref={trackRef}>
            {sources.map((source) => (
              <SliderCard key={source.url} source={source} />
            ))}
          </div>
          <div className={styles.sliderNav}>
            <button
              type="button"
              className={clsx(styles.sliderArrow, !canPrev && styles.sliderArrowOff)}
              aria-label={t('searchSliderPrev')}
              onClick={() => slideBy(-1)}
            >
              <ChevronLeft size={16} strokeWidth={2} aria-hidden />
            </button>
            <span className={styles.sliderDots} aria-hidden>
              {sources.slice(0, 8).map((source, index) => (
                <i key={source.url} data-index={index} />
              ))}
            </span>
            <button
              type="button"
              className={clsx(styles.sliderArrow, !canNext && styles.sliderArrowOff)}
              aria-label={t('searchSliderNext')}
              onClick={() => slideBy(1)}
            >
              <ChevronRight size={16} strokeWidth={2} aria-hidden />
            </button>
          </div>
        </div>
      ) : null}
      <div className={styles.content}>
        {sources.map((source) => (
          <SourceCard key={source.url} source={source} className={styles.item} />
        ))}
      </div>
    </aside>
  )
}
