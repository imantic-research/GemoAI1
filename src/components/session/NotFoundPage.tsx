import clsx from 'clsx'
import { ArrowLeft, Compass } from '../base/lucideMood.js'
import { useTranslate } from '../../i18n/index.js'
import { useIsMobile } from '../../app/viewport.js'
import { openPage } from '../../services/nav.js'
import { MobileHeader } from './MobileHeader.js'
import styles from './NotFoundPage.module.css'

/**
 * صفحة 404 — v0.7.0 (P1.11): أي رابط غير معروف (أو رابط محادثة غير موجودة)
 * يعرض صفحة واضحة بدل شاشة فارغة، مع طريق رجوع سريع للمحادثة الرئيسية.
 */
export const NotFoundPage = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  return (
    <div className={styles.container}>
      {isMobile ? <MobileHeader /> : null}
      <div className={clsx(styles.page, 'motion-page')}>
        <div className={styles.header}>
          <button
            type="button"
            className={styles.backButton}
            aria-label={t('skillDetailBack')}
            onClick={() => openPage('chat')}
          >
            <ArrowLeft size={18} aria-hidden />
          </button>
          <h1 className={styles.headerTitle}>{t('notFoundTitle')}</h1>
        </div>
        <div className={styles.body}>
          <span className={styles.icon}>
            <Compass size={30} aria-hidden />
          </span>
          <h2 className={styles.heading}>{t('notFoundHeading')}</h2>
          <p className={styles.text}>{t('notFoundText')}</p>
          <button
            type="button"
            className={styles.homeButton}
            onClick={() => openPage('chat')}
          >
            <ArrowLeft size={15} aria-hidden />
            {t('notFoundBackHome')}
          </button>
        </div>
      </div>
    </div>
  )
}
