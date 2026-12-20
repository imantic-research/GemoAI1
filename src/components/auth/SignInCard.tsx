import clsx from 'clsx'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { useSettings } from '../../services/settings.js'
import { useAuth, signInWithGoogle, signInWithApple, signInWithEmail } from '../../services/auth/store.js'
import { useSignInDialog } from './signInDialogState.js'
import { Modal } from '../base/Modal.js'
import { Button } from '../base/Button.js'
import { GoogleMark, AppleMark } from './providerMarks.js'
import styles from './SignInCard.module.css'

/* v-next — علامة Gemo الجديدة (سكوائر بملامح السحابة من مرجع المستخدم).
 * الإسناد بلون الرسم نفسه: الداكن يبرز على الفاتح والفاتح يبرز على الداكن. */
const MARK_LIGHT_THEME = new URL('../../assets/brand/mark-dark.png', import.meta.url).href
const MARK_DARK_THEME = new URL('../../assets/brand/mark-light.png', import.meta.url).href
const SIGNIN_ART = new URL('../../assets/brand/brand-art.webp', import.meta.url).href

export const SignInCard = () => {
  const t = useTranslate()
  const theme = useSettings((state) => state.themePreference)
  const open = useSignInDialog((state) => state.open)
  const mode = useSignInDialog((state) => state.mode)
  const email = useSignInDialog((state) => state.email)
  const password = useSignInDialog((state) => state.password)
  const busy = useSignInDialog((state) => state.busy)
  const formError = useSignInDialog((state) => state.formError)
  const dialog = useSignInDialog.getState()
  const authStatus = useAuth((state) => state.status)
  if (!open || authStatus === 'signedIn') return null

  const errorText = formError ? t(formError as TranslationKey) : null

  return (
    <Modal
      className={clsx(styles.dialog, theme === 'light' && styles.light)}
      title="Gemo"
      headerClassName={styles.dialogHeader}
      mainClassName={styles.dialogBody}
      closable
      onClose={() => dialog.close()}
    >
      <div className={styles.split}>
        <div className={styles.stage}>
          <div className={styles.hero}>
            <span className={styles.mascot} aria-hidden>
              <img className={styles.iconLight} src={MARK_LIGHT_THEME} alt="" draggable={false} />
              <img className={styles.iconDark} src={MARK_DARK_THEME} alt="" draggable={false} />
            </span>
            <div className={styles.title}>{mode === 'signup' ? t('authSignupTitle') : t('authSigninTitle')}</div>
            <p className={styles.subtitle}>{t('authSubtitle')}</p>
          </div>

          <div className={styles.providers}>
            <button type="button" className={styles.providerButton} onClick={() => void signInWithGoogle()}>
              <GoogleMark />
              <span>{mode === 'signup' ? t('authContinueGoogleSignup') : t('authContinueGoogle')}</span>
            </button>
            <button type="button" className={styles.providerButton} onClick={() => void signInWithApple()}>
              <AppleMark />
              <span>{mode === 'signup' ? t('authContinueAppleSignup') : t('authContinueApple')}</span>
            </button>
          </div>

          <div className={styles.divider} role="separator">
            <span>{t('authOrEmail')}</span>
          </div>

          <form
            className={styles.form}
            onSubmit={(event) => {
              event.preventDefault()
              void signInWithEmail()
            }}
          >
            {}
            <label className={styles.field}>
              <span className={styles.fieldLabel}>{t('authFieldEmail')}</span>
              <input
                className={styles.input}
                type="email"
                autoComplete="email"
                placeholder="name@example.com"
                value={email}
                onChange={(event) => dialog.setEmail(event.target.value)}
              />
            </label>
            <label className={styles.field}>
              <span className={styles.fieldLabel}>{t('authFieldPassword')}</span>
              <input
                className={styles.input}
                type="password"
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                placeholder={mode === 'signup' ? t('authPasswordSignupHint') : '••••••••'}
                value={password}
                onChange={(event) => dialog.setPassword(event.target.value)}
              />
            </label>
            {errorText ? (
              <div className={styles.formError} role="alert">{errorText}</div>
            ) : null}
            <Button type="submit" variant="primary" size="l" block disabled={busy} className={styles.submit}>
              {busy
                ? t('authWorking')
                : mode === 'signup'
                  ? t('authCreateAccountEmail')
                  : t('authSignInEmail')}
            </Button>
          </form>

          <div className={styles.switchMode}>
            {mode === 'signup' ? (
              <>
                <span>{t('authHaveAccount')}</span>
                <button type="button" className={styles.switchLink} onClick={() => dialog.setMode('signin')}>
                  {t('authSigninTitle')}
                </button>
              </>
            ) : (
              <>
                <span>{t('authNoAccount')}</span>
                <button type="button" className={styles.switchLink} onClick={() => dialog.setMode('signup')}>
                  {t('authCreateAccount')}
                </button>
              </>
            )}
          </div>
          <p className={styles.legal}>{t('authQuotaNote')}</p>

          <div className={styles.legalRow} aria-hidden>
            <span>{t('authFooterHelp')}</span>
            <span className={styles.legalDot}>·</span>
            <span>{t('authFooterTerms')}</span>
            <span className={styles.legalDot}>·</span>
            <span>{t('authFooterPrivacy')}</span>
          </div>
        </div>

        <div className={styles.art} aria-hidden>
          <img className={styles.artImage} src={SIGNIN_ART} alt="" draggable={false} />
          <div className={styles.artFade} />
        </div>
      </div>
    </Modal>
  )
}
