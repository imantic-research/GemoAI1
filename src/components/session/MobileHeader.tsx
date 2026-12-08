import { IconMenuOutline20, IconNewChatOutline20 } from '../base/icons.js'
import { useTranslate } from '../../i18n/index.js'
import { newChat } from '../../services/chat/store/index.js'
import { IconButton } from '../base/IconButton.js'
import { openMobileSider } from '../sider/mobileSiderState.js'
import { FilesHeaderButton } from './FilesHeaderButton.js'
import { ModelSelectorTop } from './ModelSelectorTop.js'
import styles from './MobileHeader.module.css'

export const MobileHeader = ({ title, sessionId }: { title?: string; sessionId?: string }) => {
  const t = useTranslate()
  return (
    <div className={styles.header}>
      <IconButton
        size="xl"
        tone="primary"
        icon={<IconMenuOutline20 />}
        aria-label={t('expandSiderbarButton')}
        onClick={openMobileSider}
      />
      {/* الجولة 10 — إصلاح «مشكله علي هواتف تبع إختيار نماذج» من الجذور: على الهاتف
          كان المنتقي غائباً كلياً (الفرع المكتبي فقط كان يركّبه) — لا تغيير نموذج
          ولا قوة تفكير من الجوال أصلاً. الآن جيب المنتقي نفسه (بشرائح Effort
          المدمجة) في رأس الهاتف: الترحيب يوسّطه بعد فراغ، والجلسة تضع العنوان
          أولاً ثم المنتقي مع الملفات ومحادثة جديدة */}
      {title === undefined ? <div className={styles.spacer} aria-hidden /> : null}
      <ModelSelectorTop />
      {title === undefined ? null : (
        <>
          <div className={styles.title}>{title}</div>
          {sessionId ? <FilesHeaderButton sessionId={sessionId} /> : null}
          <IconButton
            size="xl"
            tone="primary"
            icon={<IconNewChatOutline20 />}
            aria-label={t('newChat')}
            onClick={newChat}
          />
        </>
      )}
    </div>
  )
}
