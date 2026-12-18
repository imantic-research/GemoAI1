import clsx from 'clsx'
import { useEffect, useRef, useState } from 'react'
import {
  Link2Icon,
  LogOutIcon,
  MailIcon,
  ShieldCheckIcon,
  Trash2Icon,
  UnlinkIcon,
  UserRoundIcon,
} from '../base/lucideMood.js'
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
  confirmProviderMove,
  deleteGemoAccount,
  linkProvider,
  unlinkProvider,
  type LinkResult,
  type UnlinkResult,
} from '../../services/auth/store.js'
import { openSignIn } from '../auth/signInDialogState.js'
import { GoogleMark, AppleMark, GithubMark } from '../auth/providerMarks.js'
import { showToast } from '../base/toastState.js'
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

const toAvatarDataUrl = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('read-failed'))
    reader.onload = () => {
      const image = new Image()
      image.onerror = () => reject(new Error('decode-failed'))
      image.onload = () => {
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
  const [linkBusy, setLinkBusy] = useState<string | null>(null)
  const [moveConfirm, setMoveConfirm] = useState<string | null>(null)
  const [moveBusy, setMoveBusy] = useState(false)

  const onLink = (providerId: string) => {
    setLinkBusy(providerId)
    linkProvider(providerId)
      .then((result: LinkResult) => {
        if (result === 'linked') showToast({ key: 'linkedLinkedToast' })
        else if (result === 'moved') showToast({ key: 'linkedMovedFromOther' })
        else if (result === 'conflict') setMoveConfirm(providerId)
        else if (result === 'already-used') showToast({ key: 'linkedAlreadyUsed', type: 'error' })
        else if (result === 'already-linked') showToast({ key: 'linkedAlreadyLinked', type: 'error' })
        else if (result === 'requires-reauth') showToast({ key: 'linkedReauth', type: 'error' })
        else if (result === 'popup-blocked') showToast({ key: 'linkedPopupBlocked', type: 'error' })
        else if (result === 'provider-disabled') showToast({ key: 'linkedProviderDisabled', type: 'error' })
        else if (result === 'network') showToast({ key: 'linkedNetwork', type: 'error' })
        else if (result === 'cancelled') {
        } else showToast({ key: 'linkedFailed', type: 'error' })
      })
      .finally(() => setLinkBusy(null))
  }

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

  const effectiveName = (signedIn ? user?.displayName : localName) ?? ''
  const [nameDraft, setNameDraft] = useState(effectiveName)
  useEffect(() => {
    setNameDraft(effectiveName)
  }, [effectiveName])
  const dirty = signedIn
    ? nameDraft !== (user?.displayName ?? '')
    : nameDraft !== (localName ?? '')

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

  const moveProviderKey = moveConfirm ? providerLabelKey(moveConfirm) : null

  const onMoveConfirm = () => {
    if (!moveConfirm) return
    setMoveBusy(true)
    confirmProviderMove(moveConfirm)
      .then((result: LinkResult) => {
        if (result === 'linked') showToast({ key: 'linkedLinkedToast' })
        else if (result === 'moved') showToast({ key: 'linkedMovedFromOther' })
        else if (result === 'already-used') showToast({ key: 'linkedAlreadyUsed', type: 'error' })
        else if (result === 'requires-reauth') showToast({ key: 'linkedReauth', type: 'error' })
      })
      .finally(() => {
        setMoveBusy(false)
        setMoveConfirm(null)
      })
  }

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

      {}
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

      {}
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

      {}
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

      {}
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

      {}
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

      {moveConfirm ? (
        <AlertDialog
          open
          onOpenChange={(nextOpen) => {
            if (!nextOpen && !moveBusy) {
              setMoveConfirm(null)
            }
          }}
        >
          <AlertDialogContent size="sm">
            <AlertDialogHeader>
              <AlertDialogTitle>{t('linkedMoveConflictTitle')}</AlertDialogTitle>
              <AlertDialogDescription>
                {t('linkedMoveConflictBody', {
                  provider: moveProviderKey ? t(moveProviderKey) : '',
                })}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={moveBusy}>{t('cancel')}</AlertDialogCancel>
              <AlertDialogAction disabled={moveBusy} onClick={onMoveConfirm}>
                {moveBusy ? t('authWorking') : t('linkedMoveConflictAction')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}

      {}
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
