import clsx from 'clsx'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { useSettings } from '../../services/settings.js'
import { useAuth, signInWithGoogle, signInWithApple, signInWithEmail } from '../../services/auth/store.js'
import { useSignInDialog } from './signInDialogState.js'
import { Modal } from '../base/Modal.js'
import { Button } from '../base/Button.js'
// v1.48.3：提供方徽标统一出自 providerMarks（与 Account → 关联账户卡同一真源）
import { GoogleMark, AppleMark } from './providerMarks.js'
import styles from './SignInCard.module.css'

/**
 * v1.48.4（用户命令 «اول شي تبع تسجيل دخول تصميم اعمل مثل صوره هذه بي دقه … نفس
 * نمطها لكن بي تصميم مشروعنا و نمط مشروعنا»）：登录窗按参考图重排为左右分栏 ——
 * 左侧表单面板（Logo → 标题 → 副题 → Google/Apple → or with email 分隔 →
 * 邮箱/密码 → 主按钮 → 注册切换 → 页脚 Help·Terms·Privacy），右侧点阵艺术图
 * （Gemo 专属生成图，窄屏整体收起）。所有控件与文案仍是 Gemo 本体的：主题变量、
 * i18n 键、真实认证动作一字未动 —— 只是展示层贴齐参考图的骨架。
 */

const CLOUD_ORANGE = new URL('../../assets/brand/cloud-orange.png', import.meta.url).href
const CLOUD_BLUE = new URL('../../assets/brand/cloud-blue.png', import.meta.url).href
// v1.48.4：右侧点阵花园艺术图（参照用户参考图的 dithered 园林风格）
const SIGNIN_ART = new URL('../../assets/brand/signin-garden.png', import.meta.url).href

export const SignInCard = () => {
  const t = useTranslate()
  const theme = useSettings((state) => state.themePreference)
  const open = useSignInDialog((state) => state.open)
  const mode = useSignInDialog((state) => state.mode)
  // v1.48.4：注册表单不再有 Name 输入 —— 订阅与 setName 一并移除（状态仍存在，别处可用）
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
              <img className={styles.iconLight} src={CLOUD_ORANGE} alt="" draggable={false} />
              <img className={styles.iconDark} src={CLOUD_BLUE} alt="" draggable={false} />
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
            {/* v1.48.4（用户命令 «في تبع Create your account زيل تبع Name your name»）：
                注册表单移除 Name 输入 —— 注册只需要邮箱 + 密码；名字可随时在
                Settings → Account 里改（Firebase displayName 真实保存）。 */}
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
