import clsx from 'clsx'
import { ArrowLeft, FileText, ShieldCheck, LifeBuoy, Scale, Lock } from '../base/lucideMood.js'
import { useTranslate } from '../../i18n/index.js'
import { useIsMobile } from '../../app/viewport.js'
import { openPage } from '../../services/nav.js'
import { MobileHeader } from '../session/MobileHeader.js'
import styles from './LegalPages.module.css'

/**
 * صفحات Terms / Privacy / Help — v0.7.0 (P0.7): صفحات حقيقية داخل التطبيق
 * برابط مستقل (/terms، /privacy، /help) بدل لا شيء. النصوص قانونية فعلية
 * (آخر تحديث: v0.7.0) ومربوطة من: قائمة الحساب (Help)، وتذييل شاشة الترحيب،
 * وصفحة Help نفسها.
 */

const PageShell = ({
  title,
  icon,
  children,
}: {
  title: string
  icon: React.ReactNode
  children: React.ReactNode
}) => {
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
          <h1 className={styles.headerTitle}>{title}</h1>
        </div>
        <div className={styles.hero}>
          <span className={styles.heroIcon}>{icon}</span>
          <div className={styles.heroText}>
            <h2 className={styles.title}>{title}</h2>
            <p className={styles.updated}>{t('legalLastUpdated', { version: '0.7.0' })}</p>
          </div>
        </div>
        <div className={styles.body}>{children}</div>
      </div>
    </div>
  )
}

const Section = ({ heading, children }: { heading: string; children: React.ReactNode }) => (
  <section className={styles.section}>
    <h3 className={styles.sectionHeading}>{heading}</h3>
    <div className={styles.sectionBody}>{children}</div>
  </section>
)

export const TermsPage = () => {
  const t = useTranslate()
  return (
    <PageShell title={t('termsTitle')} icon={<Scale size={22} aria-hidden />}>
      <Section heading={t('termsAcceptHeading')}>
        <p>{t('termsAcceptBody')}</p>
      </Section>
      <Section heading={t('termsServiceHeading')}>
        <p>{t('termsServiceBody')}</p>
      </Section>
      <Section heading={t('termsAccountsHeading')}>
        <p>{t('termsAccountsBody')}</p>
      </Section>
      <Section heading={t('termsUsageHeading')}>
        <ul>
          <li>{t('termsUsageFair')}</li>
          <li>{t('termsUsageQuota')}</li>
          <li>{t('termsUsageNoAbuse')}</li>
        </ul>
      </Section>
      <Section heading={t('termsContentHeading')}>
        <p>{t('termsContentBody')}</p>
      </Section>
      <Section heading={t('termsAvailabilityHeading')}>
        <p>{t('termsAvailabilityBody')}</p>
      </Section>
      <Section heading={t('termsLiabilityHeading')}>
        <p>{t('termsLiabilityBody')}</p>
      </Section>
      <Section heading={t('termsChangesHeading')}>
        <p>{t('termsChangesBody')}</p>
      </Section>
      <Section heading={t('termsContactHeading')}>
        <p>{t('termsContactBody')}</p>
      </Section>
      <div className={styles.crossLinks}>
        <button type="button" className={styles.crossLink} onClick={() => openPage('privacy')}>
          <Lock size={14} aria-hidden /> {t('privacyTitle')}
        </button>
        <button type="button" className={styles.crossLink} onClick={() => openPage('help')}>
          <LifeBuoy size={14} aria-hidden /> {t('helpTitle')}
        </button>
      </div>
    </PageShell>
  )
}

export const PrivacyPage = () => {
  const t = useTranslate()
  return (
    <PageShell title={t('privacyTitle')} icon={<ShieldCheck size={22} aria-hidden />}>
      <Section heading={t('privacyOverviewHeading')}>
        <p>{t('privacyOverviewBody')}</p>
      </Section>
      <Section heading={t('privacyDataHeading')}>
        <ul>
          <li>{t('privacyDataAccount')}</li>
          <li>{t('privacyDataChats')}</li>
          <li>{t('privacyDataUsage')}</li>
          <li>{t('privacyDataNot')}</li>
        </ul>
      </Section>
      <Section heading={t('privacyStorageHeading')}>
        <p>{t('privacyStorageBody')}</p>
      </Section>
      <Section heading={t('privacyProvidersHeading')}>
        <p>{t('privacyProvidersBody')}</p>
      </Section>
      <Section heading={t('privacyRightsHeading')}>
        <p>{t('privacyRightsBody')}</p>
      </Section>
      <Section heading={t('privacyChildrenHeading')}>
        <p>{t('privacyChildrenBody')}</p>
      </Section>
      <Section heading={t('privacyChangesHeading')}>
        <p>{t('privacyChangesBody')}</p>
      </Section>
      <Section heading={t('privacyContactHeading')}>
        <p>{t('privacyContactBody')}</p>
      </Section>
      <div className={styles.crossLinks}>
        <button type="button" className={styles.crossLink} onClick={() => openPage('terms')}>
          <FileText size={14} aria-hidden /> {t('termsTitle')}
        </button>
        <button type="button" className={styles.crossLink} onClick={() => openPage('help')}>
          <LifeBuoy size={14} aria-hidden /> {t('helpTitle')}
        </button>
      </div>
    </PageShell>
  )
}

export const HelpPage = () => {
  const t = useTranslate()
  return (
    <PageShell title={t('helpTitle')} icon={<LifeBuoy size={22} aria-hidden />}>
      <Section heading={t('helpGettingStartedHeading')}>
        <ul>
          <li>{t('helpGettingStartedChats')}</li>
          <li>{t('helpGettingStartedModels')}</li>
          <li>{t('helpGettingStartedSkills')}</li>
        </ul>
      </Section>
      <Section heading={t('helpQuotaHeading')}>
        <p>{t('helpQuotaBody')}</p>
      </Section>
      <Section heading={t('helpShortcutsHeading')}>
        <ul>
          <li>{t('helpShortcutsLinks')}</li>
          <li>{t('helpShortcutsShare')}</li>
        </ul>
      </Section>
      <Section heading={t('helpContactHeading')}>
        <p>{t('helpContactBody')}</p>
      </Section>
      <div className={styles.crossLinks}>
        <button type="button" className={styles.crossLink} onClick={() => openPage('terms')}>
          <FileText size={14} aria-hidden /> {t('termsTitle')}
        </button>
        <button type="button" className={styles.crossLink} onClick={() => openPage('privacy')}>
          <Lock size={14} aria-hidden /> {t('privacyTitle')}
        </button>
      </div>
    </PageShell>
  )
}
