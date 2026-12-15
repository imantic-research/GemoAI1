import { create } from 'zustand'

/**
 * v3.6 — لوحة الجهد انتقلت من رقاقة مستقلة في الصندوق إلى صف «Effort ›» داخل
 * نافذة النموذج (مرجع كلود). هذا المتجر الصغير يربط الصف بالنافذة المنبثقة
 * كي تبقى لوحة الجهد مكوّناً واحداً مستقلاً (EffortControl) يجلس في الصندوق،
 * ويحمل معه زر النموذج الذي فُتحت منه كي تظهر اللوحة فوقه وعلى نفس جهته.
 */
type EffortMenuState = {
  open: boolean
  anchor: HTMLElement | null
}

export const useEffortMenu = create<EffortMenuState>(() => ({ open: false, anchor: null }))

export const openEffortMenu = (anchor?: HTMLElement | null) =>
  useEffortMenu.setState({ open: true, anchor: anchor ?? null })

export const closeEffortMenu = () => useEffortMenu.setState({ open: false, anchor: null })
