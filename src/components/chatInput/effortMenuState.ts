import { create } from 'zustand'

/**
 * v3.5 — لوحة الجهد انتقلت من رقاقة مستقلة في الصندوق إلى صف «Effort ›» داخل
 * نافذة النموذج (مرجع كلود). هذا المتجر الصغير يربط الصف بالنافذة المنبثقة
 * كي تبقى لوحة الجهد مكوّناً واحداً مستقلاً (EffortControl) يجلس في الصندوق.
 */
export const useEffortMenu = create<{ open: boolean }>(() => ({ open: false }))

export const openEffortMenu = () => useEffortMenu.setState({ open: true })
export const closeEffortMenu = () => useEffortMenu.setState({ open: false })
