import { create } from 'zustand'

/** 命令面板（Ctrl/⌘+K）：全局快捷动作入口的开合状态 */
type PaletteState = {
  open: boolean
}

export const useCommandPalette = create<PaletteState>(() => ({ open: false }))

export const openPalette = () => useCommandPalette.setState({ open: true })

export const closePalette = () => useCommandPalette.setState({ open: false })

export const togglePalette = () => useCommandPalette.setState((state) => ({ open: !state.open }))
