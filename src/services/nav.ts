import { create } from 'zustand'

/**
 * 页面导航（v9.0 unified shell）：侧边栏在页面之间导航：
 * chat（统一会话空间）/ skills（Skills Center）。
 * v1.40.0：my-gemo 页面整体移除（用户命令）—— 导航只剩会话与 Skills Center。
 * 选择会话或新建会话时自动回到 chat 页。
 */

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
