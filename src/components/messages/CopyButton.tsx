import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { MaterialCheckIcon, MaterialCopyIcon } from './MaterialActionIcons.js'
import { IconButton } from '../base/IconButton.js'
import { showToast } from '../base/toastState.js'
import { copyText } from '../../utils/clipboard.js'

export const CopyButton = ({ text }: { text: string }) => {
  const t = useTranslate()
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timerRef.current), [])

  return (
    <IconButton
      icon={copied ? <MaterialCheckIcon /> : <MaterialCopyIcon />}
      tooltip={t('copy')}
      tooltipPlacement="bottom"
      aria-pressed={copied}
      data-copied={copied ? 'true' : undefined}
      onClick={async () => {
        if (copied) {
          return
        }
        if (!(await copyText(text))) {
          showToast({ key: 'copyFailed' })
          return
        }
        setCopied(true)
        timerRef.current = setTimeout(() => setCopied(false), 1200)
      }}
    />
  )
}
