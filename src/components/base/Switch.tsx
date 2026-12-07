import clsx from 'clsx'
import styles from './Switch.module.css'

/** 开关：36x22 圆角滑轨，选中态使用主题色 */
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
