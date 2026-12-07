import clsx from 'clsx'
import styles from './Switch.module.css'

export const Switch = ({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean
  onChange: (value: boolean) => void
  label: string
  disabled?: boolean
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    className={clsx(styles.switch, checked && styles.on, disabled && styles.disabled)}
    onClick={() => onChange(!checked)}
  >
    <span className={styles.thumb} />
  </button>
)
