import clsx from 'clsx'
import styles from './GemoMascot.module.css'

/**
 * v0.8.1 — تميمة Gemo بلغة المشروع (SVG خطي، بلا صور نقطية، بلا خلفية).
 *
 * نسختان فقط، مطابقتان للصور التي أرسلها المستخدم:
 * • النهار (day): الوجه الخطي العادي — رأس بيضاوي مفتوح من أسفل اليسار،
 *   عينان قصيرتان سميكتان، وفم بشكل حلقة بذيل نازل.
 * • الليل (night): نفس الوجه وفوق رأسه قبعة ساحر (نجوم + هلال + حافة عريضة).
 *
 * «زيل عليه أي تأثير ما تعمل خليها عادي» — لا توهج، لا ظل، لا طفو، لا
 * وميض، ولا تبديل عند الضغط: الرسم ثابت، واللون من رمز الثيم فيتبع
 * الثيم الفاتح والداكن. لا طبقة خلفية إطلاقاً (شفاف تماماً).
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
      {/* الرأس: بيضاوي عريض مفتوح عند أسفل اليسار (كالرسم الأصلي) */}
      <path d="M20.1 62.1A44 33 0 1 1 21.9 92.5" strokeWidth={7} />
      {/* العينان: قصيرتان وسميكتان، مائلتان قليلاً للخارج */}
      <path d="M47.5 64.5 46.3 78" strokeWidth={9} />
      <path d="M72.5 64 73.7 77.5" strokeWidth={9} />
      {/* الفم: حلقة عند الذقن + ذيل نازل يقطع حافة الرأس */}
      <circle cx="58" cy="91.5" r="11.5" strokeWidth={7} />
      <path d="M66.5 101c3 5.6.8 9.6-3.8 12.2-3.2 1.8-5.6 2.8-7.8 5.4" strokeWidth={7} />
      {night ? (
        <g className={styles.hat}>
          {/* القبعة: مخروط مائل + حافة عريضة، بلون العلامة والحد من لون الثيم */}
          <path
            d="M27 42C33 25 45 7 59 4.5c7.6-1.4 12.4 3.2 14.8 9 .7 1.8 1.9 3 4.3 3.8-5 2.5-10.2 4.1-15.6 5 3.5 3 5.3 7.4 6.5 12l2.2 7.7Z"
            fill="var(--dsw-alias-brand-primary, #3964fe)"
            strokeWidth={4.4}
          />
          <ellipse
            cx="60"
            cy="43"
            rx="40"
            ry="9.5"
            fill="var(--dsw-alias-brand-primary, #3964fe)"
            strokeWidth={4.4}
          />
          {/* نجوم وهلال أبيض — نفس زخرفة الصورة */}
          <g fill="#ffffff" stroke="none">
            <path d="M52.5 11.5l2 4.4 4.8.4-3.7 3.1 1.1 4.7-4.2-2.4-4.2 2.4 1.1-4.7-3.7-3.1 4.8-.4z" />
            <path d="M64.5 24l1.4 3 3.3.3-2.5 2.2.7 3.2-2.9-1.7-2.9 1.7.7-3.2-2.5-2.2 3.3-.3z" />
            <path d="M43.5 24.5l1.3 2.7 3 .3-2.3 2 .6 2.9-2.6-1.5-2.6 1.5.6-2.9-2.3-2 3-.3z" />
          </g>
          <path d="M70 13a7.4 7.4 0 1 0 5.2 12.6" stroke="#ffffff" strokeWidth={3.4} fill="none" />
        </g>
      ) : null}
    </svg>
  </span>
)
