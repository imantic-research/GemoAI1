import { create } from 'zustand'

type PaletteState = {
  open: boolean
}

export const useCommandPalette = create<PaletteState>(() => ({ open: false }))

export const openPalette = () => useCommandPalette.setState({ open: true })

export const closePalette = () => useCommandPalette.setState({ open: false })

export const togglePalette = () => useCommandPalette.setState((state) => ({ open: !state.open }))
