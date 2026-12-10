import { createContext, useContext, type ReactNode } from 'react'
import clsx from 'clsx'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card.js'
import { IconLinkOutline14 } from '../base/icons.js'
import { FallbackImage } from './FallbackImage.js'
import type { Source as SourceData } from '../../services/chat/view.js'
import styles from './Source.module.css'

/**
 * prompt-kit Source (latest) — from-the-roots redesign of the sources UI.
 * https://www.prompt-kit.com/docs/source
 *
 * Source = مزوّد سياق (href/domain) يغلّف بطاقة HoverCard؛ SourceTrigger =
 * قرص مضغوط (h-5, rounded-full, muted) بفافيكون اختياري ورقم/نطاق؛
 * SourceContent = بطاقة تعويم w-80: فافيكون + النطاق، عنوان، وصف —
 * نفس بنية prompt-kit الثلاثية حرفياً، بأيقونات التطبيق وFallbackImage.
 */

type SourceContextType = {
  href: string
  domain: string
  icon: string | null
}

const SourceContext = createContext<SourceContextType | null>(null)

function useSourceContext() {
  const ctx = useContext(SourceContext)
  if (!ctx) {
    throw new Error('Source.* must be used inside <Source>')
  }
  return ctx
}

/** فافيكون prompt-kit (google s2) مع سقوط لأيقونة رابط — عبر FallbackImage */
export const faviconUrl = (href: string) =>
  `https://www.google.com/s2/favicons?sz=64&domain_url=${encodeURIComponent(href)}`

const Favicon = ({ href, icon, size }: { href: string; icon: string | null; size: 'sm' | 'md' }) => (
  <FallbackImage
    src={icon ?? faviconUrl(href)}
    fallback={<IconLinkOutline14 />}
    style={undefined}
    className={clsx(styles.favicon, size === 'md' ? styles.faviconMd : styles.faviconSm)}
    imgClassName={styles.faviconImg}
    skeletonClassName={styles.faviconSkeleton}
    fallbackClassName={clsx(
      styles.favicon,
      size === 'md' ? styles.faviconMd : styles.faviconSm,
      styles.faviconFallback
    )}
  />
)

export function Source({ source, children }: { source: SourceData; children: ReactNode }) {
  let domain = source.siteName
  try {
    domain = new URL(source.url).hostname
  } catch {
    domain = source.siteName || source.url
  }

  return (
    <SourceContext.Provider value={{ href: source.url, domain, icon: source.siteIcon }}>
      <HoverCard>{children}</HoverCard>
    </SourceContext.Provider>
  )
}

export type SourceTriggerProps = {
  label?: string | number
  showFavicon?: boolean
  className?: string
}

export function SourceTrigger({ label, showFavicon = false, className }: SourceTriggerProps) {
  const { href, domain, icon } = useSourceContext()
  const labelToShow = label ?? domain.replace('www.', '')

  return (
    <HoverCardTrigger
      render={
        <a
          className={clsx(styles.trigger, showFavicon && styles.triggerFavicon, className)}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
        />
      }
      delay={150}
      closeDelay={0}
    >
      {showFavicon ? <Favicon href={href} icon={icon} size="sm" /> : null}
      <span className={styles.triggerLabel}>{labelToShow}</span>
    </HoverCardTrigger>
  )
}

export type SourceContentProps = {
  title: string
  description?: string | null
  className?: string
}

export function SourceContent({ title, description, className }: SourceContentProps) {
  const { href, domain, icon } = useSourceContext()

  return (
    <HoverCardContent className={clsx(styles.card, className)}>
      <a className={styles.cardLink} href={href} target="_blank" rel="noopener noreferrer">
        <div className={styles.cardDomainRow}>
          <Favicon href={href} icon={icon} size="md" />
          <div className={styles.cardDomain}>{domain.replace('www.', '')}</div>
        </div>
        <div className={styles.cardTitle}>{title}</div>
        {description ? <div className={styles.cardDescription}>{description}</div> : null}
      </a>
    </HoverCardContent>
  )
}
