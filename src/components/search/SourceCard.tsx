import clsx from 'clsx'
import type { Source } from '../../services/chat/view.js'
import { formatDate } from '../../utils/format.js'
import { faviconUrl } from './Source.js'
import { FallbackImage } from './FallbackImage.js'
import { IconLinkOutline14 } from '../base/icons.js'
import styles from './SourceCard.module.css'

const formatPublishedAt = (value: string | null) => (value ? (formatDate(value, '/') ?? value) : '')

/**
 * بطاقة مصدر — prompt-kit Source (latest) من الجذور:
 * صف النطاق (فافيكون + النطاق + التاريخ) ثم العنوان ثم الوصف —
 * نفس لغة بطاقة التعويم (SourceContent) في تصميم prompt-kit.
 * https://www.prompt-kit.com/docs/source
 */
export const SourceCard = ({ source, className }: { source: Source; className?: string }) => {
  const date = formatPublishedAt(source.publishedAt)
  let domain = source.siteName
  try {
    domain = new URL(source.url).hostname.replace('www.', '')
  } catch {
    domain = source.siteName || source.url
  }
  return (
    <a className={styles.anchor} href={source.url} target="_blank" rel="noreferrer">
      <div className={clsx(styles.card, className)}>
        <div className={styles.metaRow}>
          <FallbackImage
            src={source.siteIcon ?? faviconUrl(source.url)}
            fallback={<IconLinkOutline14 />}
            style={undefined}
            className={styles.favicon}
            imgClassName={styles.faviconImg}
            skeletonClassName={styles.faviconSkeleton}
            fallbackClassName={clsx(styles.favicon, styles.faviconFallback)}
          />
          <span className={styles.domain}>{domain}</span>
          {date ? <span className={styles.date}>{date}</span> : null}
        </div>
        <div className={styles.title}>{source.title}</div>
        {source.snippet ? <div className={styles.snippet}>{source.snippet}</div> : null}
      </div>
    </a>
  )
}
