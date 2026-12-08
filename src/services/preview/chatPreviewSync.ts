import {
  openLiveProject,
  syncLiveProjectFile,
  useWebProject,
  type LiveProjectFile,
} from './webProjectState.js'
import { isWebProject } from './webPreview.js'
import type { DeliveryFile } from '../chat/fileDelivery.js'

const WEB_EXT = /\.(html?|css|mjs|js|json|svg)$/i

/**
 * الجولة 8 — جسر البريفيو مع الشات (طلب المستخدم: «لما يكتب النموذج كود، البريفيو
 * ما تخدمش معاه… وعند إعادة الكتابة ياخذ الكود الثاني، أنت تلقائي وحده»):
 * كل اكتمال رد شات مُسلِّم لمشروع ويب يفتح البريفيو الحي تلقائياً (أول مرة)،
 * وعند أي تسليم لاحق لنفس الجلسة يُحدّث الملفات المتغيرة فقط — فالبريفيو يتبع
 * أحدث كود بلا نقرات. Agent يستخدم syncLiveProjectFile أصلاً (tools.ts).
 */
const toLiveFiles = (files: DeliveryFile[]): LiveProjectFile[] =>
  files
    .filter((file) => WEB_EXT.test(file.name))
    .map((file) => ({ name: file.name, language: file.language, content: file.code }))

export const syncChatDeliveryPreview = async (
  sessionId: string,
  title: string,
  files: DeliveryFile[]
): Promise<boolean> => {
  const liveFiles = toLiveFiles(files)
  if (liveFiles.length === 0 || !isWebProject(liveFiles)) {
    return false
  }
  const project = useWebProject.getState().project
  if (project && project.sessionId === sessionId) {
    let changed = false
    for (const file of liveFiles) {
      const existing = project.files.find((entry) => entry.name === file.name)
      if (!existing || existing.content !== file.content) {
        syncLiveProjectFile(sessionId, file)
        changed = true
      }
    }
    return changed
  }
  let server: { base: string; entry: string } | undefined
  try {
    const { isPreviewServerReady, publishPreviewProject, previewServerUrl, normalizePreviewPath } =
      await import('./previewServer.js')
    if (await isPreviewServerReady()) {
      const htmlEntry =
        liveFiles.find((file) => /^index\.html?$/i.test(file.name))?.name ??
        liveFiles.find((file) => /\.html?$/i.test(file.name))?.name
      const published = await publishPreviewProject(
        sessionId,
        liveFiles.map((file) => ({ name: file.name, content: file.content })),
        htmlEntry
      )
      if (published.ok) {
        const publishedEntry = normalizePreviewPath(htmlEntry ?? '') ?? 'index.html'
        server = { base: previewServerUrl(sessionId, publishedEntry), entry: publishedEntry }
      }
    }
  } catch {
    server = undefined
  }
  // entry ثابت لكل جلسة — لا يُطفئ البريفيو عند التسليمات المتكررة
  openLiveProject(`chat-${sessionId}`, title || 'Live project', liveFiles, sessionId, server)
  return true
}
