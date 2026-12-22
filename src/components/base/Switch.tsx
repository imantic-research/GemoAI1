import clsx from 'clsx'
import styles from './Switch.module.css'

export const Switch = ({
  checked,
  onChange,
  label,
  disabled = false,
  tone = 'brand',
}: {
  checked: boolean
  onChange: (value: boolean) => void
  label: string
  disabled?: boolean
  /** v0.7.1 — tone: «brand» (الأزرق الافتراضي) أو «green» (طراز صفحة المهارات) */
  tone?: 'brand' | 'green'
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    className={clsx(
      styles.switch,
      checked && styles.on,
      tone === 'green' && styles.green,
      disabled && styles.disabled
    )}
    onClick={() => onChange(!checked)}
  >
    <span className={styles.thumb} />
  </button>
)
