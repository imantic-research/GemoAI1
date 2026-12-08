import { create } from 'zustand'

/**
 * صفحات التطبيق: chat (مساحة المحادثة الموحّدة) / plugins (Skills Center)
 * / skill-detail (صفحة تفصيل المهارة) / settings (الإعدادات كصفحة كاملة — الجولة 7:
 * أمر المستخدم «تصير صفحه كامله يعني ما عد تفتح وجه نص منبثقة»).
 *
 * v0.6.1 design pass (أمر المستخدم «لم ا اضغط علي اسم سكيلز مش علي زر اقدر ادخل
 * صفحه وتضهرلي شنوا مكتوب في سكيلز»): صفحة skill-detail تحمل skillId وتعرض
 * نص SKILL.md الكامل + شريط الإجراءات السفلي (Try skill / Enable–Disable skill).
 */

export type AppPage = 'chat' | 'plugins' | 'skill-detail' | 'settings'

type PageNavState = {
  page: AppPage
  /** skill-detail 页的目标技能 id（openPage('skill-detail', id) 时携带） */
  detailSkillId: string | null
}

export const usePageNav = create<PageNavState>(() => ({ page: 'chat', detailSkillId: null }))

export const openPage = (page: AppPage, detailSkillId?: string) => {
  usePageNav.setState({
    page,
    detailSkillId: page === 'skill-detail' ? (detailSkillId ?? null) : null,
  })
}

export const backToChat = () => {
  usePageNav.setState({ page: 'chat', detailSkillId: null })
}

export const currentPage = (): AppPage => usePageNav.getState().page
