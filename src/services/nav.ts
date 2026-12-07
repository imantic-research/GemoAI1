import { create } from 'zustand'

export type AppPage = 'chat' | 'plugins'

type PageNavState = {
  page: AppPage
}

export const usePageNav = create<PageNavState>(() => ({ page: 'chat' }))

export const openPage = (page: AppPage) => {
  usePageNav.setState({ page })
}

export const backToChat = () => {
  usePageNav.setState({ page: 'chat' })
}

export const currentPage = (): AppPage => usePageNav.getState().page
