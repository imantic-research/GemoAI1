import { create } from 'zustand'

/**
 * v-next — لوحات المودل والجهد والإرفاق صارت داخلية داخل الـ composer:
 * لوحة واحدة معروضة في كل لحظة ('model' أو 'effort' أو 'attach') ومكان عرضها (slot)
 * عنصر داخل الصندوق نفسه — بلا نافذة عائمة على document.body.
 *
 * `panel` = المحتوى المطبوخ حالياً (يبقى مثبَّتاً أثناء إغلاق الحركة)،
 * `open` = الهدف: false تشغّل انكماش السلايد ثم تُفرَّغ `panel` بعد CLEAR_MS
 * كي تظهر حركة الإغلاق ناعمة بدل اختفاء المحتوى فجأة.
 */
export type ComposerPanelKind = 'model' | 'effort' | 'attach'

type ComposerPanelState = {
  panel: ComposerPanelKind | null
  open: boolean
  slot: HTMLElement | null
}

export const useComposerPanel = create<ComposerPanelState>(() => ({
  panel: null,
  open: false,
  slot: null,
}))

const CLEAR_MS = 320
let closeTimer: ReturnType<typeof setTimeout> | null = null

const clearCloseTimer = () => {
  if (closeTimer) {
    clearTimeout(closeTimer)
    closeTimer = null
  }
}

export const setComposerPanel = (panel: ComposerPanelKind | null): void => {
  clearCloseTimer()
  useComposerPanel.setState({ panel, open: panel !== null })
}

export const closeComposerPanel = (): void => {
  clearCloseTimer()
  useComposerPanel.setState({ open: false })
  closeTimer = setTimeout(() => {
    useComposerPanel.setState({ panel: null })
    closeTimer = null
  }, CLEAR_MS)
}

export const toggleComposerPanel = (panel: ComposerPanelKind): void => {
  const state = useComposerPanel.getState()
  if (state.open && state.panel === panel) {
    closeComposerPanel()
  } else {
    setComposerPanel(panel)
  }
}

export const registerComposerPanelSlot = (slot: HTMLElement | null): void =>
  useComposerPanel.setState({ slot })
