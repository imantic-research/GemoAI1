import { useSyncExternalStore } from 'react'
import { useSettings, type ThemePreference } from '../services/settings.js'

export type Theme = 'light' | 'dark'

const query = window.matchMedia('(prefers-color-scheme: dark)')

const subscribeOsTheme = (listener: () => void) => {
  query.addEventListener('change', listener)
  return () => query.removeEventListener('change', listener)
}

const getOsTheme = (): Theme => (query.matches ? 'dark' : 'light')

const resolveTheme = (preference: ThemePreference, osTheme: Theme): Theme =>
  preference === 'system' ? osTheme : preference

export const useTheme = (): Theme => {
  const preference = useSettings((state) => state.themePreference)
  const osTheme = useSyncExternalStore(subscribeOsTheme, getOsTheme)
  return resolveTheme(preference, osTheme)
}

const syncPageBackground = () => {
  const backgroundColor = getComputedStyle(document.body).backgroundColor
  document.documentElement.style.backgroundColor = backgroundColor
  // v3.4.0 — قد توجد أكثر من وسم theme-color (واحد لكل prefers-color-scheme):
  // كلها يجب أن تحمل لون الخلفية الفعلي لا الأولى فقط.
  document.querySelectorAll('meta[name="theme-color"]').forEach((meta) => meta.setAttribute('content', backgroundColor))
}

const applyTheme = (theme: Theme) => {
  const body = document.body
  body.classList.add('change-theme')
  body.classList.toggle('dark', theme === 'dark')
  body.classList.toggle('light', theme === 'light')
  if (theme === 'dark') {
    body.setAttribute('data-ds-dark-theme', 'dark')
  } else {
    body.removeAttribute('data-ds-dark-theme')
  }
  // v3.4.0 — هوية الثيم المحلولة على <html> أيضاً: مرجع واحد للـCSS العام
  // (html[data-theme]) ولمتصفّحات الإضافات، بلا قراءة getComputedStyle.
  document.documentElement.dataset.theme = theme
  document.documentElement.style.colorScheme = theme
  if (document.readyState === 'complete') {
    syncPageBackground()
  }
  // v3.4.0 — نافذة «بلا انتقال» تُغلق بعد إطار كامل (recalc + paint) لا بعد
  // setTimeout(0): كانت قد تنطفئ قبل إعادة حساب الأنماط فيلتحم التبديل
  // بلقطة انتقالية قصيرة (وميض) عند تغيير الثيم.
  requestAnimationFrame(() => {
    requestAnimationFrame(() => body.classList.remove('change-theme'))
  })
}

let appliedTheme: Theme | null = null

const syncTheme = () => {
  const theme = resolveTheme(useSettings.getState().themePreference, getOsTheme())
  if (theme !== appliedTheme) {
    appliedTheme = theme
    applyTheme(theme)
  }
}

export const setupTheme = () => {
  syncTheme()
  if (document.readyState !== 'complete') {
    window.addEventListener('load', syncPageBackground, { once: true })
  }
  query.addEventListener('change', syncTheme)
  useSettings.subscribe(syncTheme)
}
