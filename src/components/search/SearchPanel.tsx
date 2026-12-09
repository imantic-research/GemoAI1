import { useTranslate } from '../../i18n/index.js'
import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Globe } from '../base/lucideMood.js'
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

const PAGE_LABELS = (url: string): string => siteNameFromUrl(url)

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
  const isMobile = useIsMobile()
  const { width, dragging, onHandlePointerDown, resetWidth, nudgeWidth } = usePanelResize(
    'gemocode:panel-width-search',
    390
  )
  const trackRef = useRef<HTMLDivElement | null>(null)
  const [canPrev, setCanPrev] = useState(false)
  const [canNext, setCanNext] = useState(false)
  /* الجولة 14 — «حسن طريقه ابحث»: نقاط الشريط صارت حية — النقطة النشطة تتبع
     موضع التمرير فتدل على البطاقة المعروضة (كانت ثابتة كلها بلون واحد) */
  const [activeDot, setActiveDot] = useState(0)

  useEffect(() => {
    const track = trackRef.current
    if (!track) {
      return
    }
    const update = () => {
      setCanPrev(track.scrollLeft > 4)
      setCanNext(track.scrollLeft + track.clientWidth < track.scrollWidth - 4)
      const card = track.querySelector<HTMLElement>(`.${styles.slideCard}`)
      const step = (card?.offsetWidth ?? 240) + 12
      setActiveDot(step > 0 ? Math.round(track.scrollLeft / step) : 0)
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
    track.scrollBy({ left: direction * step, behavior: 'smooth' })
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
                <i key={source.url} data-index={index} data-active={index === activeDot} />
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
