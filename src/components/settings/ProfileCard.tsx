import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
// v1.44.0（用户命令 «انت ماتعود نرسم ايقونات بل استعمل مكتبات رتقيه»）：
// lucide-react 全程 —— 不手绘 SVG。
// v1.48.2（用户命令 «صلح تبع account تراه مربوط صح … تبع email تراه في مسجل
// ايمايل و تبع يوزر ما عندي ما اعمل بيها و اربطه صح بي نضام موجود تبع فاير باس
// و ضيف تسجيل بي GitHub or apple او حذف حساب او تغير اسم حساب»）：
// Account 卡从假字段改为 Firebase 真源 —— 从根重建：
// - 已登录：Email 行 = Firebase 账户邮箱（只读 + 登录方式说明，不再可编辑、
//   不再有本机假邮箱）；Display name = 编辑草稿 → Save changes 直写
//   Firebase profile（updateProfile）；Username 字段整体删除（用户没有也不需要）；
// - 新增：登录方式徽标（Google / Apple / GitHub / Email）、危险区「删除账户」
//   （Firebase deleteUser + 二次确认 + 需要重登的诚实提示）；
// - 未登录：同卡形 —— 名字本地可编辑（诚实说明 stored locally），Email 行
//   不再显示假值而是「Sign in to sync」，身份卡提供 Sign in 入口。
import {
  Link2Icon,
  LogOutIcon,
  MailIcon,
  ShieldCheckIcon,
  Trash2Icon,
  UnlinkIcon,
  UserRoundIcon,
} from 'lucide-react'
import { IconCameraOutline16, IconTrashOutline16, IconUserOutline16 } from '../base/icons.js'
import { useTranslate } from '../../i18n/index.js'
import {
  setAvatar,
  setDisplayName,
  useSettings,
} from '../../services/settings.js'
import {
  useAuth,
  changeAccountName,
  deleteGemoAccount,
  linkProvider,
  unlinkProvider,
  type LinkResult,
  type UnlinkResult,
} from '../../services/auth/store.js'
import { openSignIn } from '../auth/signInDialogState.js'
// v1.48.3：关联账户卡的提供方徽标 —— 与登入窗同一真源（providerMarks）
import { GoogleMark, AppleMark, GithubMark } from '../auth/providerMarks.js'
import { showToast } from '../base/toastState.js'
// v1.48.2：删除账户确认弹层 —— 与会话删除同一 shadcn AlertDialog 骨架
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog.js'
import styles from './ProfileCard.module.css'

const MAX_AVATAR_INPUT_BYTES = 12 * 1024 * 1024
const AVATAR_SIZE = 256

/** 读取图片文件并缩放为方形 JPEG data URL */
const toAvatarDataUrl = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('read-failed'))
    reader.onload = () => {
      const image = new Image()
      image.onerror = () => reject(new Error('decode-failed'))
      image.onload = () => {
        // 中心方形裁剪后缩放
        const side = Math.min(image.naturalWidth, image.naturalHeight)
        const sx = (image.naturalWidth - side) / 2
        const sy = (image.naturalHeight - side) / 2
        const canvas = document.createElement('canvas')
        canvas.width = AVATAR_SIZE
        canvas.height = AVATAR_SIZE
        const context = canvas.getContext('2d')
        if (!context) {
          reject(new Error('canvas-unavailable'))
          return
        }
        context.imageSmoothingQuality = 'high'
        context.drawImage(image, sx, sy, side, side, 0, 0, AVATAR_SIZE, AVATAR_SIZE)
        resolve(canvas.toDataURL('image/jpeg', 0.88))
      }
      image.src = String(reader.result)
    }
    reader.readAsDataURL(file)
  })

/** 登录方式 → 展示名（v1.48.2 provider 徽标） */
const providerLabelKey = (provider: string | null) =>
  provider === 'google.com'
    ? 'profileProviderGoogle'
    : provider === 'apple.com'
      ? 'profileProviderApple'
      : provider === 'github.com'
        ? 'profileProviderGithub'
        : provider === 'password'
          ? 'profileProviderEmail'
          : null

/** v1.48.3 关联账户行：OAuth 提供方 →（徽标，名称 key）—— Email 关联走密码表单，不在此卡 */
const LINKABLE_PROVIDERS: { id: string; labelKey: 'profileProviderGoogle' | 'profileProviderApple' | 'profileProviderGithub'; Mark: typeof GoogleMark }[] = [
  { id: 'google.com', labelKey: 'profileProviderGoogle', Mark: GoogleMark },
  { id: 'github.com', labelKey: 'profileProviderGithub', Mark: GithubMark },
  { id: 'apple.com', labelKey: 'profileProviderApple', Mark: AppleMark },
]

export const ProfileCard = () => {
  const t = useTranslate()
  const authStatus = useAuth((state) => state.status)
  const user = useAuth((state) => state.user)
  const signedIn = authStatus === 'signedIn' && user !== null
  const avatar = useSettings((state) => state.avatar)
  const localName = useSettings((state) => state.displayName)
  const fileRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [deleteConfirm, setDeleteConfirm] = useState(false)
  const [deleteBusy, setDeleteBusy] = useState(false)
  // v1.48.3：关联账户操作中态（按 providerId 记录，行内按钮各自禁用）
  const [linkBusy, setLinkBusy] = useState<string | null>(null)

  /** 关联次要账户：linkWithPopup 结果逐条诚实提示（同一 uid 多登录方式）。
   *  v1.48.4：新增结果分支 —— popup 被拦 / 提供方未启用 / 网络 / 用户关弹窗（静默） */
  const onLink = (providerId: string) => {
    setLinkBusy(providerId)
    linkProvider(providerId)
      .then((result: LinkResult) => {
        if (result === 'linked') showToast({ key: 'linkedLinkedToast' })
        else if (result === 'moved') showToast({ key: 'linkedMovedFromOther' })
        else if (result === 'already-used') showToast({ key: 'linkedAlreadyUsed', type: 'error' })
        else if (result === 'already-linked') showToast({ key: 'linkedAlreadyLinked', type: 'error' })
        else if (result === 'requires-reauth') showToast({ key: 'linkedReauth', type: 'error' })
        else if (result === 'popup-blocked') showToast({ key: 'linkedPopupBlocked', type: 'error' })
        else if (result === 'provider-disabled') showToast({ key: 'linkedProviderDisabled', type: 'error' })
        else if (result === 'network') showToast({ key: 'linkedNetwork', type: 'error' })
        else if (result === 'cancelled') {
          /* 用户自己关掉了弹窗 —— 不是失败，保持安静 */
        } else showToast({ key: 'linkedFailed', type: 'error' })
      })
      .finally(() => setLinkBusy(null))
  }

  /** 解除关联：Firebase unlink（至少保留一种登录方式 —— 诚实提示）。
   *  v1.48.4：requires-reauth 也有专属指引文案，不再落笼统 failed */
  const onUnlink = (providerId: string) => {
    setLinkBusy(providerId)
    unlinkProvider(providerId)
      .then((result: UnlinkResult) => {
        if (result === 'unlinked') showToast({ key: 'linkedUnlinkedToast' })
        else if (result === 'last-provider') showToast({ key: 'linkedLastProvider', type: 'error' })
        else if (result === 'requires-reauth') showToast({ key: 'linkedReauth', type: 'error' })
        else showToast({ key: 'linkedFailed', type: 'error' })
      })
      .finally(() => setLinkBusy(null))
  }

  // 生效名字：登录 = Firebase displayName（本地值只作未登录档案），未登录 = 本地
  const effectiveName = (signedIn ? user?.displayName : localName) ?? ''
  // 名字草稿：与生效值不同 → Save changes 浮现
  const [nameDraft, setNameDraft] = useState(effectiveName)
  useEffect(() => {
    setNameDraft(effectiveName)
  }, [effectiveName])
  const dirty = signedIn
    ? nameDraft !== (user?.displayName ?? '')
    : nameDraft !== (localName ?? '')

  // 头像来源：本地上传优先；登录且未上传时显示 Firebase 头像
  const avatarSrc = avatar ?? (signedIn ? user?.photoURL ?? null : null)
  const initial = effectiveName.trim().charAt(0).toUpperCase() || ''
  const providerKey = signedIn ? providerLabelKey(user?.provider ?? null) : null

  const pick = () => fileRef.current?.click()

  const onFile = (file: File | undefined) => {
    if (!file) {
      return
    }
    if (!file.type.startsWith('image/')) {
      showToast({ key: 'profileAvatarInvalid', type: 'error' })
      return
    }
    if (file.size > MAX_AVATAR_INPUT_BYTES) {
      showToast({ key: 'profileAvatarTooLarge', type: 'error' })
      return
    }
    setBusy(true)
    toAvatarDataUrl(file)
      .then((dataUrl) => setAvatar(dataUrl))
      .catch(() => showToast({ key: 'profileAvatarInvalid', type: 'error' }))
      .finally(() => setBusy(false))
  }

  /** 保存：登录 = 直写 Firebase profile（改名）；未登录 = 本地显示名 */
  const save = () => {
    if (signedIn) {
      setSaving(true)
      changeAccountName(nameDraft)
        .then((ok) => {
          if (ok) setNameDraft(nameDraft.trim())
        })
        .finally(() => setSaving(false))
    } else {
      setDisplayName(nameDraft.trim() || null)
      showToast({ key: 'profileChangesSaved' })
    }
  }

  /** 删除账户：Firebase deleteUser；需要重登时给诚实指引而不是笼统失败 */
  const onDeleteConfirm = () => {
    setDeleteBusy(true)
    deleteGemoAccount()
      .then((result) => {
        setDeleteConfirm(false)
        if (result === 'deleted') {
          showToast({ key: 'profileDeleteDone' })
        } else if (result === 'requires-reauth') {
          showToast({ key: 'profileDeleteRequiresReauth', type: 'error' })
        } else {
          showToast({ key: 'profileDeleteFailed', type: 'error' })
        }
      })
      .finally(() => setDeleteBusy(false))
  }

  return (
    <div className={styles.stack}>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(event) => {
          onFile(event.target.files?.[0])
          event.target.value = ''
        }}
      />

      {/* 卡 1 · 身份：头像（悬停更换）+ 名字 + Free account / Local profile */}
      <div className={styles.identityCard}>
        <div className={styles.avatarArea}>
          <button
            type="button"
            className={styles.avatarButton}
            aria-label={t('profileAvatarUpload')}
            title={t('profileChangePhoto')}
            onClick={pick}
            disabled={busy}
          >
            {avatarSrc ? (
              <img className={styles.avatarImage} src={avatarSrc} alt={effectiveName} />
            ) : (
              <span className={styles.avatarPlaceholder}>
                {initial ? (
                  <span className={styles.avatarInitial}>{initial}</span>
                ) : (
                  <IconUserOutline16 />
                )}
              </span>
            )}
            <span className={styles.avatarOverlay}>
              <IconCameraOutline16 />
            </span>
          </button>
          {avatar ? (
            <button
              type="button"
              className={styles.avatarRemove}
              aria-label={t('profileAvatarRemove')}
              title={t('profileAvatarRemove')}
              onClick={() => setAvatar(null)}
            >
              <IconTrashOutline16 />
            </button>
          ) : null}
        </div>
        <div className={styles.identityText}>
          <div className={styles.identityName}>
            {effectiveName.trim() || t('profileDefaultName')}
          </div>
          <div className={styles.identityBadge}>
            <span className={styles.identityBadgeDot} aria-hidden />
            {signedIn ? t('profileFreeAccount') : t('profileLocalBadge')}
          </div>
          {providerKey ? (
            <div className={styles.identityProvider}>
              <ShieldCheckIcon aria-hidden />
              {t('profileSignedInWith', { provider: t(providerKey) })}
            </div>
          ) : null}
        </div>
      </div>

      {/* 卡 2 · 字段：Display name（可编辑）+ Email（真实账户邮箱，只读）。
          v1.48.2：Username 字段已从根删除 —— 用户没有也不需要。 */}
      <div className={styles.fieldsCard}>
        <label className={styles.fieldRow}>
          <span className={styles.fieldLabel}>{t('profileDisplayNameLabel')}</span>
          <span className={styles.inputWrap}>
            <input
              className={styles.input}
              type="text"
              placeholder={t('profileDisplayNamePlaceholder')}
              value={nameDraft}
              maxLength={40}
              onChange={(event) => setNameDraft(event.target.value)}
            />
            <UserRoundIcon className={styles.inputIcon} aria-hidden />
          </span>
          <span className={styles.fieldHint}>
            {signedIn ? t('profileNameHintAccount') : t('profileNameHint')}
          </span>
        </label>
        <span className={styles.fieldDivider} aria-hidden />
        <div className={styles.fieldRow}>
          <span className={styles.fieldLabel}>{t('profileEmailLabel')}</span>
          <span className={styles.inputWrap}>
            <span className={clsx(styles.input, styles.inputReadonly)} aria-readonly>
              {signedIn && user?.email ? user.email : t('profileEmailNone')}
            </span>
            <MailIcon className={styles.inputIcon} aria-hidden />
          </span>
          <span className={styles.fieldHint}>
            {signedIn ? t('profileEmailHintAccount') : t('profileEmailHintSignedOut')}
          </span>
        </div>
      </div>

      {/* 卡 3 · 关联账户（v1.48.3 新增，仅登录态）：把 GitHub / Apple 并入
          当前 Firebase 账户（同一 uid 多登录方式）—— Google 已是本账户的一部分 */}
      {signedIn ? (
        <div className={styles.linkedCard}>
          <div className={styles.linkedHead}>
            <span className={styles.linkedTitle}>{t('linkedAccountsTitle')}</span>
            <span className={styles.linkedDesc}>{t('linkedAccountsDesc')}</span>
          </div>
          <div className={styles.linkedRows}>
            {LINKABLE_PROVIDERS.map(({ id, labelKey, Mark }) => {
              const linked = (user?.providers ?? []).includes(id)
              const isBusy = linkBusy === id
              return (
                <div key={id} className={styles.linkedRow}>
                  <span className={styles.linkedMark} aria-hidden>
                    <Mark />
                  </span>
                  <span className={styles.linkedName}>{t(labelKey)}</span>
                  <span
                    className={clsx(styles.linkedState, linked && styles.linkedStateOn)}
                  >
                    {linked ? t('linkedConnected') : t('linkedNotLinked')}
                  </span>
                  {linked ? (
                    <button
                      type="button"
                      className={styles.linkedActionButton}
                      disabled={isBusy}
                      onClick={() => onUnlink(id)}
                    >
                      <UnlinkIcon size={13} strokeWidth={1.9} aria-hidden />
                      {isBusy ? t('authWorking') : t('linkedUnlinkAction')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={clsx(styles.linkedActionButton, styles.linkedActionLink)}
                      disabled={isBusy}
                      onClick={() => onLink(id)}
                    >
                      <Link2Icon size={13} strokeWidth={1.9} aria-hidden />
                      {isBusy ? t('authWorking') : t('linkedLinkAction')}
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      ) : null}

      {/* 卡 4 · 账户类型 + 登录入口（未登录）/ 删除账户（登录） */}
      <div className={styles.typeCard}>
        <span className={styles.typeLabel}>{t('profileAccountLabel')}</span>
        <span className={styles.typeValue}>{t('profileAccountValue')}</span>
      </div>

      {signedIn ? (
        <div className={styles.dangerCard}>
          <div className={styles.dangerText}>
            <div className={styles.dangerTitle}>{t('profileDeleteTitle')}</div>
            <div className={styles.dangerDesc}>{t('profileDeleteDesc')}</div>
          </div>
          <button
            type="button"
            className={styles.dangerButton}
            onClick={() => setDeleteConfirm(true)}
          >
            <Trash2Icon size={14} strokeWidth={1.9} aria-hidden />
            {t('profileDeleteAction')}
          </button>
        </div>
      ) : (
        <div className={styles.signinCard}>
          <div className={styles.dangerText}>
            <div className={styles.dangerTitle}>{t('profileSigninTitle')}</div>
            <div className={styles.dangerDesc}>{t('profileSigninDesc')}</div>
          </div>
          <button
            type="button"
            className={styles.signinButton}
            onClick={() => openSignIn('signin')}
          >
            <LogOutIcon size={14} strokeWidth={1.9} aria-hidden />
            {t('authSignInAction')}
          </button>
        </div>
      )}

      {/* 保存栏：改动未保存时浮现 —— 登录态直写 Firebase，未登录存本机 */}
      <div className={clsx(styles.saveBar, dirty && styles.saveBarDirty)} aria-hidden={!dirty}>
        <button
          type="button"
          className={styles.saveButton}
          disabled={!dirty || saving}
          tabIndex={dirty ? 0 : -1}
          onClick={save}
        >
          {t('profileSaveChanges')}
        </button>
      </div>

      {/* 删除账户二次确认 —— 与会话删除同一 AlertDialog 骨架（shadcn/ui base） */}
      {deleteConfirm ? (
        <AlertDialog
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen && !deleteBusy) {
              setDeleteConfirm(false)
            }
          }}
        >
          <AlertDialogContent size="sm">
            <AlertDialogHeader>
              <AlertDialogTitle>{t('profileDeleteConfirmTitle')}</AlertDialogTitle>
              <AlertDialogDescription>
                {t('profileDeleteConfirmBody')}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={deleteBusy}>{t('cancel')}</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                disabled={deleteBusy}
                onClick={onDeleteConfirm}
              >
                {deleteBusy ? t('authWorking') : t('profileDeleteConfirmAction')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </div>
  )
}
