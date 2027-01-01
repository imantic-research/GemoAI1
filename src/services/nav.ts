import { create } from 'zustand'

/**
 * نظام توجيه الصفحات (URL Routing) — v0.7.0 (P1.11):
 *
 * كل صفحة في التطبيق لها رابط مستقل (History API، بلا مكتبات خارجية) والتنقل
 * الداخلي نفسه يمر من هنا فتصبح الأزرار الأمامية/الخلفية للمتصفح، والتحديث،
 * وفتح رابط مباشرة، ومشاركة الروابط — كلها تعمل بنفس السلوك:
 *
 *   /                       المحادثة الرئيسية (جلسة جديدة/الترحيب)
 *   /chat/:id               محادثة محددة (تُحمّل إن وُجدت، و404 إن لم توجد)
 *   /skills  /plugins       مركز المهارات (اسمان لنفس الصفحة)
 *   /skills/:id             تفاصيل مهارة (Bank: /skills/bank:<id>)
 *   /settings               الإعدادات العامة
 *   /settings/:section      قسم إعدادات (providers/appearance/account/usage/…)
 *   /memory  /usage  /account  مسارات مباشرة لأقسام الإعدادات
 *   /help  /terms  /privacy صفحات المساعدة والشروط والخصوصية
 *   /projects/:id           مشروع محدد (جلسة المشروع — نفس تحميل /chat/:id)
 *   أي مسار آخر              صفحة 404
 *
 * - openPage/openSettings تمر عبر pushPath فيدخل التنقل في التاريخ (Back/Forward).
 * - تبديل الجلسة النشطة يستبدل المسار الحالي فقط (بلا إغراق التاريخ).
 * - initRouter يُستدعى مرة قبل عرض التطبيق: يقرأ المسار الأول ويطبّقه، ويستمع
 *   لـpopstate (أزرار المتصفح)، ويوفّر applyRoute للدمج مع حالة التطبيق.
 */

export type AppPage =
  | 'chat'
  | 'plugins'
  | 'skill-detail'
  | 'settings'
  | 'help'
  | 'terms'
  | 'privacy'
  | 'not-found'

type PageNavState = {
  page: AppPage
  /** skill-detail 页的目标技能 id（openPage('skill-detail', id) 时携带） */
  detailSkillId: string | null
  /** الجلسة المطلوبة من المسار الحالي (/chat/:id أو /projects/:id) */
  routeSessionId: string | null
  /** المسار الخام عند 404 (لعرضه في صفحة الخطأ) */
  notFoundPath: string | null
}

export const usePageNav = create<PageNavState>(() => ({
  page: 'chat',
  detailSkillId: null,
  routeSessionId: null,
  notFoundPath: null,
}))

export const openPage = (page: AppPage, detailSkillId?: string) => {
  if (page === 'skill-detail' && detailSkillId) {
    pushPath(`/skills/${encodeURIComponent(detailSkillId)}`)
    return
  }
  pushPath(pathForPage(page))
}

export const backToChat = () => {
  pushPath(activeSessionId ? `/chat/${activeSessionId}` : '/')
}

export const currentPage = (): AppPage => usePageNav.getState().page

// ---------------------------------------------------------------------------
// Route parsing
// ---------------------------------------------------------------------------

export type AppRoute = {
  page: AppPage
  sessionId: string | null
  skillId: string | null
  settingsSection: string | null
  notFoundPath: string | null
}

/** أقسام الإعدادات المدعومة في الرابط — "account" هو الاسم العام لقسم الحساب
 *  (profile داخلياً)، والبقية بأسمائها نفسها. */
const SETTINGS_PATH_SECTIONS: Record<string, string> = {
  general: 'general',
  providers: 'providers',
  appearance: 'appearance',
  account: 'profile',
  usage: 'usage',
  memory: 'memory',
  data: 'data',
  personality: 'personality',
  prompts: 'prompts',
  profile: 'profile',
}

const PAGE_FOR_PATH: Record<string, AppPage> = {
  '': 'chat',
  skills: 'plugins',
  plugins: 'plugins',
  settings: 'settings',
  help: 'help',
  terms: 'terms',
  privacy: 'privacy',
}

/** مسارات مختصرة مباشرة لأقسام الإعدادات (/memory، /usage، /account). */
const SETTINGS_DIRECT_ROUTES: Record<string, string> = {
  memory: 'memory',
  usage: 'usage',
  account: 'profile',
}

/** v3.8.1 — فك ترميز مقطع مسار بلا رمي: رابط مثل /chat/% كان يرمي URIError
 *  داخل boot() قبل إنشاء الجذر فتبقى الصفحة بيضاء. المقطع غير القابل للفك
 *  يبقى كما هو فتصل الصفحة إلى 404 بدل الانهيار. */
const decodePathPart = (part: string): string => {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

export const parsePath = (rawPath: string): AppRoute => {
  const path = rawPath.split('?')[0].split('#')[0] || '/'
  const parts = path.split('/').filter(Boolean).map((part) => decodePathPart(part))

  if (parts.length === 0) {
    return { page: 'chat', sessionId: null, skillId: null, settingsSection: null, notFoundPath: null }
  }

  const [head, second] = parts

  if (head === 'chat' && parts.length === 2 && second) {
    return { page: 'chat', sessionId: second, skillId: null, settingsSection: null, notFoundPath: null }
  }

  if (head === 'projects' && parts.length === 2 && second) {
    // مشروع = جلسة تحتوي مشروعاً/ملفات — نفس تحميل المحادثة
    return { page: 'chat', sessionId: second, skillId: null, settingsSection: null, notFoundPath: null }
  }

  if (head === 'skills') {
    if (parts.length === 1) {
      return { page: 'plugins', sessionId: null, skillId: null, settingsSection: null, notFoundPath: null }
    }
    if (parts.length === 2 && second) {
      return { page: 'skill-detail', sessionId: null, skillId: second, settingsSection: null, notFoundPath: null }
    }
  }

  if (head === 'settings') {
    if (parts.length === 1) {
      return { page: 'settings', sessionId: null, skillId: null, settingsSection: null, notFoundPath: null }
    }
    if (parts.length === 2 && second && SETTINGS_PATH_SECTIONS[second]) {
      return {
        page: 'settings',
        sessionId: null,
        skillId: null,
        settingsSection: SETTINGS_PATH_SECTIONS[second],
        notFoundPath: null,
      }
    }
  }

  if (parts.length === 1 && SETTINGS_DIRECT_ROUTES[head]) {
    return {
      page: 'settings',
      sessionId: null,
      skillId: null,
      settingsSection: SETTINGS_DIRECT_ROUTES[head]!,
      notFoundPath: null,
    }
  }

  if (parts.length === 1 && PAGE_FOR_PATH[head] && head !== '' && head !== 'chat') {
    return {
      page: PAGE_FOR_PATH[head],
      sessionId: null,
      skillId: null,
      settingsSection: null,
      notFoundPath: null,
    }
  }

  return {
    page: 'not-found',
    sessionId: null,
    skillId: null,
    settingsSection: null,
    notFoundPath: path,
  }
}

export const pathForPage = (page: AppPage): string => {
  switch (page) {
    case 'chat':
      return activeSessionId ? `/chat/${activeSessionId}` : '/'
    case 'plugins':
      return '/skills'
    case 'settings':
      return settingsPathForCurrentSection()
    case 'help':
      return '/help'
    case 'terms':
      return '/terms'
    case 'privacy':
      return '/privacy'
    default:
      return '/'
  }
}

// ---------------------------------------------------------------------------
// History plumbing
// ---------------------------------------------------------------------------

/** معرّف الجلسة النشطة — يحدّثه متجر المحادثة عبر setActiveSessionId (بلا استيراد
 *  دائري) ويستخدمه بناء مسار "/chat/:id" عند العودة للمحادثة. */
let activeSessionId: string | null = null

/** القسم الحالي للإعدادات — يُقرأ عند بناء مسار /settings/:section */
let currentSettingsSection: string | null = null

let routerReady = false
/** يمنع حلقة: أثناء تطبيق مسار جاء من المتصفح لا نعيد الدفع. */
let applyingFromHistory = false

export const setActiveSessionId = (id: string | null) => {
  activeSessionId = id
}

export const setActiveSettingsSection = (section: string | null) => {
  currentSettingsSection = section
}

const currentPath = (): string => {
  if (typeof location === 'undefined') {
    return '/'
  }
  return `${location.pathname}${location.search}${location.hash}`
}

/** طبّق مساراً على حالة التطبيق (بلا لمس التاريخ). */
export const applyRoute = (route: AppRoute) => {
  usePageNav.setState({
    page: route.page,
    detailSkillId: route.page === 'skill-detail' ? route.skillId : null,
    routeSessionId: route.sessionId,
    notFoundPath: route.page === 'not-found' ? route.notFoundPath : null,
  })
  if (route.page === 'settings') {
    // رابط /settings بلا قسم = القسم العام (general)
    currentSettingsSection = route.settingsSection ?? 'general'
    onSettingsSection?.(currentSettingsSection)
  } else {
    currentSettingsSection = null
  }
}

/** دفع مسار جديد في التاريخ (زر الرجوع يعود للمسار السابق). */
export const pushPath = (path: string) => {
  if (!routerReady) {
    applyRoute(parsePath(path))
    return
  }
  const target = path.startsWith('/') ? path : `/${path}`
  if (target === location.pathname) {
    applyRoute(parsePath(target))
    return
  }
  applyingFromHistory = true
  try {
    history.pushState(null, '', target)
    applyRoute(parsePath(target))
  } finally {
    applyingFromHistory = false
  }
}

/** استبدال المسار الحالي (لتبديل الجلسات دون إغراق التاريخ). */
export const replacePath = (path: string) => {
  if (!routerReady) {
    applyRoute(parsePath(path))
    return
  }
  applyingFromHistory = true
  try {
    history.replaceState(null, '', path)
    applyRoute(parsePath(path))
  } finally {
    applyingFromHistory = false
  }
}

/** مسار الجلسة الحالي — تستخدمه مزامنة الجلسات في App. */
export const chatPathForSession = (id: string | null): string => (id ? `/chat/${id}` : '/')

/** يُستدعى مرة واحدة عند الإقلاع (قبل render) — يقرأ الرابط الأول ويستمع
 *  لأزرار المتصفح الأمامية/الخلفية. */
export const initRouter = (onSection: (section: string) => void) => {
  if (routerReady) {
    return
  }
  onSettingsSection = onSection
  routerReady = true
  applyRoute(parsePath(currentPath()))
  window.addEventListener('popstate', () => {
    if (applyingFromHistory) {
      return
    }
    applyRoute(parsePath(currentPath()))
  })
}

let onSettingsSection: ((section: string) => void) | null = null

const settingsPathForCurrentSection = (): string => {
  const section = currentSettingsSection
  if (!section || section === 'general') {
    return '/settings'
  }
  // profile داخلياً = account في الرابط (مواصفة المستخدم)
  const publicName = section === 'profile' ? 'account' : section
  return `/settings/${publicName}`
}
