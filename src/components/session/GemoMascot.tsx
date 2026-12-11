import clsx from 'clsx'
import styles from './GemoMascot.module.css'

/**
 * v0.8.0 — تميمة Gemo بلغة المشروع (SVG خطي، بلا صور نقطية).
 *
 * نسختان فقط، كما في الصور التي أرسلها المستخدم:
 * • النهار (day): الوجه الخطي العادي.
 * • الليل (night): نفس الوجه وفوق رأسه قبعة ساحر بنجوم وهلال.
 *
 * «زيل عليه أي تأثير ما تعمل خليها عادي» — لا توهج، لا ظل، لا طفو، لا
 * وميض، ولا تبديل عند الضغط: الرسم ثابت، واللون من رمز الثيم فيتبع
 * الثيم الفاتح والداكن.
 */
export const GemoMascot = ({ night, className }: { night: boolean; className?: string }) => (
  <span
    className={clsx(styles.mascot, className)}
    data-slot="gemo-mascot"
    data-variant={night ? 'night' : 'day'}
    aria-hidden
  >
    <svg
      viewBox="0 0 120 120"
      fill="none"
      stroke="currentColor"
      strokeWidth={6.5}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {/* الوجه: دائرة مفتوحة من أسفل اليسار + عينان + فم بشكل حلقة بذيل */}
      <path d="M60 30c23 0 41 16 41 38s-18 38-41 38c-15.5 0-29-8.5-36-21.5" />
      <path d="M47 58v11" />
      <path d="M73 58v11" />
      <circle cx="60" cy="84" r="10" />
      <path d="M70 84c0 10-4 17-10 22" />
      {night ? (
        <g className={styles.hat}>
          <path
            d="M60 4c3.5 0 5.5 2.5 7.5 7L82 42H38l14.5-31C54.5 6.5 56.5 4 60 4Z"
            fill="var(--dsw-alias-brand-primary, #3964fe)"
            stroke="none"
          />
          <ellipse cx="60" cy="44" rx="33" ry="8" fill="var(--dsw-alias-brand-primary, #3964fe)" stroke="none" />
          <path d="M60 4c3.5 0 5.5 2.5 7.5 7L82 42H38l14.5-31C54.5 6.5 56.5 4 60 4Z" strokeWidth={4} />
          <ellipse cx="60" cy="44" rx="33" ry="8" strokeWidth={4} />
          <g fill="#ffffff" stroke="none">
            <path d="M56 15l1.7 3.8 4.1.4-3.1 2.7.9 4-3.6-2.1-3.6 2.1.9-4-3.1-2.7 4.1-.4z" />
            <path d="M69 29l1.2 2.7 2.9.3-2.2 1.9.6 2.8-2.5-1.5-2.5 1.5.6-2.8-2.2-1.9 2.9-.3z" />
            <path d="M49 31l1.1 2.4 2.6.3-2 1.7.5 2.5-2.2-1.3-2.2 1.3.5-2.5-2-1.7 2.6-.3z" />
          </g>
          <path d="M63 23a6 6 0 1 0 4.6 9.6" stroke="#ffffff" strokeWidth={3} fill="none" />
        </g>
      ) : null}
    </svg>
  </span>
)
