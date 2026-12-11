import clsx from 'clsx'
import styles from './GemoMascot.module.css'

/**
 * v0.8.2 — تميمة Gemo: صورة واحدة فقط، مطابقة للصورة التي أرسلها المستخدم.
 *
 * «زيل كل صوره و خلي هذه فقط»: لا نسخة نهار/ليل بعد الآن — قبعة الساحر
 * الزرقاء بالنجوم والهلال دائماً. «ما تزيل خلفيتها تمام»: الرسم داخل لوحة
 * مربعة مستديرة الحواف بلون سطح الثيم (فاتحة/داكنة)، فلا يبقى أبيض صريح
 * ولا يُقصّ دائرياً. «ما تعمل عليها تأثير»: لا ظل، لا توهج، لا فلتر، لا
 * حركة، ولا تبديل عند الضغط — الخطوط والألوان ثابتة.
 *
 * اللون: الوجه من رمز الثيم (label-primary) فيظهر في الثيمين، والقبعة زرقاء
 * ثابتة، والنجوم والهلال بيضاء.
 */
const STAR =
  'M0-1L.294-.309L1-.309L.44.118L.647.809L0 .382L-.647.809L-.44.118L-1-.309L-.294-.309Z'

const Star = ({ x, y, r }: { x: number; y: number; r: number }) => (
  <path d={STAR} transform={`translate(${x} ${y}) scale(${r})`} />
)

export const GemoMascot = ({ className }: { className?: string }) => (
  <span className={clsx(styles.plate, className)} data-slot="gemo-mascot" aria-hidden>
    <svg
      className={styles.art}
      viewBox="0 0 120 120"
      fill="none"
      stroke="currentColor"
      strokeWidth={6.5}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {/* الوجه: بيضاوي عريض مفتوح من الأسفل، وعينان سميكتان تحته مباشرة */}
      <path d="M41 106A38 27 0 1 1 79 106" strokeWidth={7} />
      <path d="M47.5 58v14" strokeWidth={9} />
      <path d="M72.5 58v14" strokeWidth={9} />
      {/* الفم: حلقة عند الذقن + ذيل نازل يقطع حافة الوجه */}
      <circle cx="62" cy="90" r="10.5" strokeWidth={7} />
      <path d="M70 96c3 6 0 10-6 13" strokeWidth={7} />

      {/* قبعة الساحر: مخروط طويل مائل + حافة عريضة، بنفس الأزرق في الثيمين */}
      <g className={styles.hat} transform="translate(61 49) scale(1.12) translate(-61 -49)">
        <path
          d="M44 48C46 35 53 19 60 11c2.5-2.5 6.5-2.5 8.5 1l3 4.5-3.5 2 3 3.5c2 2.5.5 6-2.5 6.5L80 48Z"
          strokeWidth={4} />
        <ellipse cx="61" cy="48" rx="31" ry="7.5" transform="rotate(-3 61 48)" strokeWidth={4} />
        <g stroke="none">
          <Star x={62} y={19} r={3.8} />
          <Star x={72} y={27} r={2.7} />
          <Star x={55} y={30} r={2.4} />
          <Star x={53} y={42} r={3} />
          <Star x={71} y={41} r={2.5} />
          {/* الهلال */}
          <path d="M63 28a6 6 0 1 0 5.5 9.4A6.9 6.9 0 0 1 63 28Z" />
        </g>
      </g>
    </svg>
  </span>
)
