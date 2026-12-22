import { create } from 'zustand'
import type { LinkedMessage } from '../../i18n/index.js'

type ToastState = { id: number; message: LinkedMessage | string | null }

export const useToast = create<ToastState>(() => ({ id: 0, message: null }))

const DURATION = 3000
const LINK_DURATION = 5000
let timer = 0

export const showToast = (message: LinkedMessage | string) => {
  window.clearTimeout(timer)
  useToast.setState((state) => ({ id: state.id + 1, message }))
  const duration = typeof message !== 'string' && message.link ? LINK_DURATION : DURATION
  timer = window.setTimeout(() => useToast.setState({ message: null }), duration)
}
