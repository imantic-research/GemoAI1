import { useEffect, useState } from 'react'
import { Eye, EyeOff, X } from 'lucide-react'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { useAuth, signInWithGoogle, signInWithApple, signInWithEmail } from '../../services/auth/store.js'
import { useSignInDialog } from './signInDialogState.js'
import { GoogleMark, AppleMark } from './providerMarks.js'
import styles from './SignInCard.module.css'

const MARK_LIGHT_THEME = new URL('../../assets/brand/mark-dark.png', import.meta.url).href
const MARK_DARK_THEME = new URL('../../assets/brand/mark-light.png', import.meta.url).href
const SIGNIN_ART = new URL('../../assets/brand/brand-art.webp', import.meta.url).href

export const SignInSurface = ({
  mode,
  email,
  password,
  busy,
  errorText,
  onClose,
  onModeChange,
  onEmailChange,
  onPasswordChange,
  onSubmit,
  onGoogle,
  onApple,
  embedded = false,
}: {
  mode: 'signin' | 'signup'
  email: string
  password: string
  busy: boolean
  errorText: string | null
  onClose: () => void
  onModeChange: (next: 'signin' | 'signup') => void
  onEmailChange: (value: string) => void
  onPasswordChange: (value: string) => void
  onSubmit: () => void
  onGoogle: () => void
  onApple: () => void
  embedded?: boolean
}) => {
  const t = useTranslate()
  const [showPassword, setShowPassword] = useState(false)

  return (
    <div
      className={embedded ? styles.embeddedPage : styles.fullPage}
      role={embedded ? undefined : 'dialog'}
      aria-modal={embedded ? undefined : true}
      aria-label={mode === 'signup' ? t('authSignupTitle') : t('authSigninTitle')}
    >
      <div className={styles.backdropArt} aria-hidden>
        <img className={styles.artImage} src={SIGNIN_ART} alt="" draggable={false} />
        <div className={styles.artScrim} />
      </div>

      {!embedded ? (
        <button
          type="button"
          className={styles.closeBtn}
          aria-label={t('close')}
          onClick={onClose}
        >
          <X size={20} strokeWidth={1.7} aria-hidden />
        </button>
      ) : null}

      <div className={styles.center}>
        <div className={styles.brandRow}>
          <span className={styles.mascot} aria-hidden>
            <img className={styles.iconLight} src={MARK_LIGHT_THEME} alt="" draggable={false} />
            <img className={styles.iconDark} src={MARK_DARK_THEME} alt="" draggable={false} />
          </span>
          <span className={styles.brandWordmark}>Gemo AI</span>
        </div>

        <p className={styles.subtitle}>
          {mode === 'signup' ? t('authSignupTitle') : t('authSubtitle')}
        </p>

        <form
          className={styles.form}
          onSubmit={(event) => {
            event.preventDefault()
            onSubmit()
          }}
        >
          <label className={styles.srOnly} htmlFor="gemo-auth-email">
            {t('authFieldEmail')}
          </label>
          <input
            id="gemo-auth-email"
            className={styles.input}
            type="email"
            autoComplete="email"
            placeholder={t('authFieldEmail')}
            value={email}
            onChange={(event) => onEmailChange(event.target.value)}
          />

          <div className={styles.passwordWrap}>
            <label className={styles.srOnly} htmlFor="gemo-auth-password">
              {t('authFieldPassword')}
            </label>
            <input
              id="gemo-auth-password"
              className={styles.passwordInput}
              type={showPassword ? 'text' : 'password'}
              autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
              placeholder={mode === 'signup' ? t('authPasswordSignupHint') : t('authFieldPassword')}
              value={password}
              onChange={(event) => onPasswordChange(event.target.value)}
            />
            <button
              type="button"
              className={styles.eyeToggle}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              aria-pressed={showPassword}
              onClick={() => setShowPassword((value) => !value)}
            >
              {showPassword ? <EyeOff size={18} strokeWidth={1.6} aria-hidden /> : <Eye size={18} strokeWidth={1.6} aria-hidden />}
            </button>
          </div>

          {errorText ? (
            <div className={styles.formError} role="alert">{errorText}</div>
          ) : null}

          <div className={styles.modeRow}>
            <span className={styles.modeHint}>
              {mode === 'signup' ? t('authHaveAccount') : t('authNoAccount')}
            </span>
            <button
              type="button"
              className={styles.switchLink}
              onClick={() => onModeChange(mode === 'signup' ? 'signin' : 'signup')}
            >
              {mode === 'signup' ? t('authSigninTitle') : t('authCreateAccount')}
            </button>
          </div>

          <button type="submit" className={styles.primarySubmit} disabled={busy}>
            {busy
              ? t('authWorking')
              : mode === 'signup'
                ? t('authCreateAccount')
                : t('authSignInAction')}
          </button>
        </form>

        <div className={styles.divider} role="separator">
          <span>or</span>
        </div>

        <div className={styles.providers}>
          <button
            type="button"
            className={styles.providerButton}
            disabled={busy}
            onClick={onGoogle}
          >
            <GoogleMark />
            <span>{mode === 'signup' ? t('authContinueGoogleSignup') : t('authContinueGoogle')}</span>
          </button>
          <button
            type="button"
            className={styles.providerButton}
            disabled={busy}
            onClick={onApple}
          >
            <AppleMark />
            <span>{mode === 'signup' ? t('authContinueAppleSignup') : t('authContinueApple')}</span>
          </button>
        </div>
      </div>
    </div>
  )
}

export const SignInCard = () => {
  const t = useTranslate()
  const open = useSignInDialog((state) => state.open)
  const mode = useSignInDialog((state) => state.mode)
  const email = useSignInDialog((state) => state.email)
  const password = useSignInDialog((state) => state.password)
  const busy = useSignInDialog((state) => state.busy)
  const formError = useSignInDialog((state) => state.formError)
  const dialog = useSignInDialog.getState()
  const authStatus = useAuth((state) => state.status)

  useEffect(() => {
    if (!open || authStatus === 'signedIn') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        dialog.close()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, authStatus, dialog])

  if (!open || authStatus === 'signedIn') return null

  const errorText = formError ? t(formError as TranslationKey) : null

  return (
    <SignInSurface
      mode={mode}
      email={email}
      password={password}
      busy={busy}
      errorText={errorText}
      onClose={() => dialog.close()}
      onModeChange={(next) => dialog.setMode(next)}
      onEmailChange={(value) => dialog.setEmail(value)}
      onPasswordChange={(value) => dialog.setPassword(value)}
      onSubmit={() => void signInWithEmail()}
      onGoogle={() => void signInWithGoogle()}
      onApple={() => void signInWithApple()}
    />
  )
}

export const SignInPagePreview = () => {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  return (
    <SignInSurface
      embedded
      mode={mode}
      email={email}
      password={password}
      busy={false}
      errorText={null}
      onClose={() => {}}
      onModeChange={setMode}
      onEmailChange={setEmail}
      onPasswordChange={setPassword}
      onSubmit={() => {}}
      onGoogle={() => {}}
      onApple={() => {}}
    />
  )
}
