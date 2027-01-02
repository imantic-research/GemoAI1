import { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { CodeBlock } from '../components/markdown/CodeBlock.js'
import { TextShimmer } from '../components/ui/TextShimmer.js'
import { SkillSlashPalette } from '../components/chatInput/SkillSlash.js'
import { Markdown } from '../components/markdown/Markdown.js'
import { Citations, toCitationItems, type CitationItem } from '../components/search/Citations.js'
import { ActivityTimeline } from '../components/messages/timeline/ActivityTimeline.js'
import { InteractiveCards, InteractiveProvider } from '../components/messages/InteractiveCards.js'
import { QuestionDock } from '../components/messages/QuestionDock.js'
import { UserMessage } from '../components/messages/UserMessage.js'
import { TurnScrubber } from '../components/messages/TurnScrubber.js'
import { extractUserTurns } from '../components/messages/messageEnhancements.js'
import { ChatInput } from '../components/chatInput/ChatInput.js'
import { FileCard } from '../components/files/FileCard.js'
import { AnnouncementBanner } from '../components/base/AnnouncementBanner.js'
import { LivePhaseLoader } from '../components/ui/LivePhaseLoader.js'
import {
  MemorySavedSeparator,
  ModelSwitchSeparator,
  SessionCompactedSeparator,
} from '../components/messages/ChatEventSeparator.js'
import { UsageIntelligence, type UsagePreviewData } from '../components/settings/UsageIntelligence.js'
import { ModelsSettings, type ModelsPreviewConfig } from '../components/settings/ModelsSettings.js'
import { MemoryStudio } from '../components/settings/MemoryStudio.js'
import { ProviderCenter } from '../components/settings/ProviderCenter.js'
import {
  NotificationCenterPreview,
  type NotificationPreviewItem,
} from '../components/notifications/NotificationCenter.js'
import { Sider } from '../components/sider/Sider.js'
import { CollapsedSider } from '../components/sider/CollapsedSider.js'
import { SignInPagePreview } from '../components/auth/SignInCard.js'
import type { MemoryEntry } from '../services/memory/store.js'
import { enqueueQueuedSend } from '../services/chat/store/sendQueue.js'
import { interactiveCardsOf, type InteractiveSpec } from '../services/chat/interactive.js'
import { buildReplyView, type Source } from '../services/chat/view.js'
import { closeCitations, focusCitation } from '../components/search/citationsState.js'
import { useSkillBank } from '../services/tools/skills.js'
import { useIntegrations } from '../services/integrations/store.js'
import '../app/theme.css'
import '../app/fonts.css'
import '../app/global.css'
import '../app/motion.css'
import '../styles/tw.css'

const demoHtml = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  body { font-family: system-ui, sans-serif; margin: 0; display: grid; place-items: center; height: 100vh;
         background: linear-gradient(160deg, #f7f6f2, #eef1f6); color: #1f2430; }
  .card { background: #fff; border-radius: 18px; box-shadow: 0 10px 30px rgba(20,30,60,.12);
          padding: 36px 44px; max-width: 520px; }
  h1 { margin: 0 0 10px; font-size: 26px; }
  p { margin: 0; color: #667; line-height: 1.6; }
</style>
</head>
<body>
<div class="card">
  <h1>Composer Dock</h1>
  <p>A floating composer panel preview rendered inside the new Code|Preview tab.</p>
</div>
</body>
</html>`

const demoMermaid = `flowchart LR
  A["1. قراءة الطلب"] --> B["2. استرجاع السياق"]
  B --> C["3. الأدوات والمهارات"]
  C --> D["4. التنفيذ"]
  D --> E["5. الرد النهائي"]
  style A fill:#f59e0b,color:#111
  style B fill:#a78bfa,color:#111
  style C fill:#ec4899,color:#111
  style D fill:#60a5fa,color:#111
  style E fill:#cbd5e1,color:#111`

/* v2.23 — JSON مضغوط بسطر واحد: التمرير يطبّعه بمسافتين قبل العرض
   (المفاتيح أزرق، النقطتان خافتة، القيم الحرفية بنفسجي). */
const demoMinifiedJson =
  '{"model":"Gemo-2.7","stream":true,"limits":{"context":131072,"output":[8192,16384]},"flags":{"thinking":true,"vision":false,"null":null}}'

const demoTs = `import { useState } from 'react'

export function useCounter(initial = 0) {
  const [count, setCount] = useState(initial)
  return {
    count,
    increment: () => setCount((n) => n + 1),
    reset: () => setCount(initial),
  }
}`

/** شريحتا الأدوات/المهارة في الرسالة المرسلة — نفس عائلة التصميم الحية. */
const chipStyles = `
.gemo-chip-row { display: flex; flex-wrap: wrap; gap: 6px; margin: 10px 0; }
.gemo-tool-chip { display: inline-flex; align-items: center; gap: 5px; height: 24px; padding: 0 10px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-brand-primary, #3964fe) 24%, transparent);
  border-radius: 999px; background: color-mix(in srgb, var(--dsw-alias-brand-primary, #3964fe) 8%, transparent);
  color: var(--dsw-alias-brand-primary, #3964fe); font-size: 11.5px; font-weight: 600; }
.gemo-skill-chip { display: inline-flex; align-items: center; gap: 5px; height: 24px; padding: 0 10px;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary, #202430) 16%, transparent);
  border-radius: 999px; background: color-mix(in srgb, var(--dsw-alias-label-primary, #202430) 6%, transparent);
  color: var(--dsw-alias-label-secondary, #6e7480); font-size: 11.5px; font-weight: 600; }
/* لوحة «/» داخل الـ harness: تُعرض عبر portal على body — ثابتة عادة؛
   نجعلها داخل التدفق كي لا تغطي المحتوى في اللقطات الكاملة. */
body:has(#design-harness-root) [class*="palette"] {
  position: relative !important;
  left: auto !important;
  bottom: auto !important;
  width: 460px !important;
}
`

const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section style={{ marginTop: 28 }}>
    <h2 style={{ font: '600 13px/18px var(--ds-font-family, sans-serif)', color: '#888', margin: '0 0 10px' }}>{title}</h2>
    {children}
  </section>
)

const Harness = () => {
  useEffect(() => {
    const style = document.createElement('style')
    style.textContent = chipStyles
    document.head.appendChild(style)
    return () => style.remove()
  }, [])

  const allSkills = useIntegrations((state) => state.skills)
  const enabled = useMemo(
    () => (allSkills.every((skill) => skill.enabled) ? allSkills : allSkills.filter((skill) => skill.enabled)),
    [allSkills]
  )
  useSkillBank((state) => state.skills)
  const demoSkills = enabled.slice(0, 4)
  const fallbackSkills = [
    { id: 'skill-gemo-writer', name: 'Gemo Writer', description: 'Use when the user needs emails, posts, articles or stories written from scratch.', enabled: true, builtIn: true, category: 'writing' as const, prompt: '', createdAt: 0 },
    { id: 'skill-deep-research', name: 'Deep Research', description: 'Explore complex topics with structured, multi-source research.', enabled: true, builtIn: true, category: 'analysis' as const, prompt: '', createdAt: 0 },
  ]
  const skills = demoSkills.length > 0 ? demoSkills : fallbackSkills

  return (
    <div style={{ padding: 24, display: 'flex', flexDirection: 'column', maxWidth: 860, margin: '0 auto' }}>
      <h1 style={{ font: '600 18px/24px sans-serif', margin: 0 }}>Design Harness — v3.9.0</h1>

      <Section title="1 · TextShimmer (ShiningText gradient sweep: one layer, 1.2s linear, RTL-safe)">
        <div style={{ fontSize: 15, fontWeight: 550 }}>
          <TextShimmer text="Working for 10s" active />
        </div>
      </Section>


      <Section title="3 · Code Block — html file · Code|Preview tabs + copy + fullscreen">
        <CodeBlock code={demoHtml} infostring="tsx input_box.html" loading={false} />
      </Section>

      <Section title="4 · Code Block — plain code (no tabs)">
        <CodeBlock code={demoTs} infostring="ts" loading={false} />
      </Section>

      <Section title="5 · Sent chips in chat (tools = blue · skill = gray)">
        <div className="gemo-chip-row">
          <span className="gemo-tool-chip">◎ Image</span>
          <span className="gemo-tool-chip">◎ Deep Research</span>
          <span className="gemo-skill-chip">⚗ Gemo Writer</span>
        </div>
      </Section>

      <Section title="6 · Slash palette (/) — enabled skills">
        <SkillSlashPalette
          skills={skills as never}
          activeIndex={0}
          position={{ bottom: 460, left: 24, width: 460 }}
          onHover={() => {}}
          onSelect={() => {}}
          onClose={() => {}}
        />
      </Section>

      <Section title="7 · v2.14 Citations (beUI 2026) — markers + collapsible Sources + favicons">
        <CitationsHarness />
      </Section>

      <Section title="8 · v2.14 Research timeline — unified search row + live ticker">
        <ResearchHarness />
      </Section>

      <Section title="9 · v2.18 Vibe timeline — distinct operation icons, live loader, tree rail, search results card">
        <VibeTimelineHarness />
      </Section>

      <Section title="10 · v2.19 Question card — Mistral reference: numbered rows, free-text row, circular send">
        <VibeQuestionHarness />
      </Section>

      <Section title="11 · v2.20 Mermaid block — brand removed, Copy in its place, reversed buttons, single canvas">
        <CodeBlock code={demoMermaid} infostring="mermaid" loading={false} />
      </Section>

      <Section title="12 · v2.21 Question dock from a real chat fence (the inline copy is deleted)">
        <FenceQuestionHarness />
      </Section>

      <Section title="13 · v2.19 Question dock — rises out of the composer">
        <QuestionDockHarness />
      </Section>

      <Section title="14 · v2.20 Fence meta through Markdown — filename after the language keeps Preview tabs">
        <div style={{ maxWidth: 620 }}>
          <Markdown
            content={'```html demo-page.html\n<p>Fence metadata survives parsing.</p>\n```'}
            loading={false}
            cacheKey="harness-fence-meta"
            disableLink
          />
        </div>
      </Section>

      <Section title="15 · v2.23 JSON quality — minified fence normalized to a 2-space pretty print + JSON palette">
        <div style={{ maxWidth: 620 }}>
          <Markdown
            content={'```json\n' + demoMinifiedJson + '\n```'}
            loading={false}
            cacheKey="harness-v223-json"
            disableLink
          />
        </div>
      </Section>

      <Section title="16 · Google AI 2026 — TurnScrubber rail + auto-folded long UserMessage">
        <TurnAndFoldHarness />
      </Section>

      <Section title="17 · Queued Send Tray — framed above composer, Arabic RTL-safe, zero duplicate text">
        <QueuedSendTrayHarness />
      </Section>

      <Section title="18 · Markdown Polish — table copy actions, hairline callouts, unboxed quote, RTL list">
        <MarkdownPolishHarness />
      </Section>

      <Section title="19 · Live phase loader — thinking red swirl / responding orange sphere (crisp dither)">
        <div style={{ display: 'flex', alignItems: 'center', gap: 24, flexWrap: 'wrap' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
            <LivePhaseLoader phase="thinking" size={22} /> Thinking
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 14 }}>
            <LivePhaseLoader phase="responding" size={22} /> Responding
          </span>
          <LivePhaseLoader phase="thinking" size={48} />
          <LivePhaseLoader phase="responding" size={48} />
        </div>
      </Section>

      <Section title="20 · Attachment cards — rich format previews (composer compact · chat)">
        <div style={{ display: 'grid', gap: 14 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {[
              ['design-spec.pdf', 2_411_520],
              ['notes.md', 18_204],
              ['budget.xlsx', 94_120],
              ['report.docx', 312_880],
              ['slides.pptx', 1_820_400],
              ['bundle.zip', 7_310_004],
              ['index.tsx', 6_512],
              ['data.json', 2_048],
              ['photo.png', 901_122],
              ['clip.mp4', 18_400_000],
            ].map(([name, size]) => (
              <FileCard
                key={name as string}
                compact
                name={name as string}
                size={size as number}
                onPreview={() => {}}
                onRemove={() => {}}
              />
            ))}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            {[
              ['contract.pdf', 1_204_888],
              ['research.md', 44_820],
              ['metrics.csv', 12_980],
              ['archive.rar', 32_120_000],
            ].map(([name, size]) => (
              <FileCard
                key={name as string}
                name={name as string}
                size={size as number}
                onPreview={() => {}}
                onRemove={() => {}}
              />
            ))}
          </div>
        </div>
      </Section>

      <Section title="21 · Announcement banners — 4 semantic variants (info, success, warning, error)">
        <div id="showcase-announcements" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <AnnouncementBanner
            contained
            variant="info"
            title="Maintenance on Sunday, 02:00 to 03:00 UTC"
            description="Search is read-only meanwhile."
            onDismiss={() => {}}
            dismissLabel="Dismiss maintenance notice"
          />
          <AnnouncementBanner
            contained
            variant="success"
            title="Exports are back to normal speed"
            actionLabel="View status"
            onAction={() => {}}
          />
          <AnnouncementBanner
            contained
            variant="warning"
            title="Your trial ends in 3 days"
            actionLabel="Add a payment method"
            onAction={() => {}}
          />
          <AnnouncementBanner
            contained
            variant="error"
            title="Webhooks are delayed in eu-west-1"
            actionLabel="Follow the incident"
            onAction={() => {}}
            onDismiss={() => {}}
            dismissLabel="Dismiss incident notice"
          />
        </div>
      </Section>

      <Section title="22 · Typeset — minimalist chat markdown prose & hairline table">
        <div
          id="showcase-typeset"
          style={{
            maxWidth: 680,
            padding: 28,
            borderRadius: 16,
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-base)',
          }}
        >
          <Markdown
            content={demoTypesetMarkdown}
            loading={false}
            cacheKey="harness-typeset"
            disableLink
          />
        </div>
      </Section>

      <Section title="23 · Unified uploads — image thumbnail & document share one modern FileCard">
        <div id="showcase-uploads" style={{ display: 'grid', gap: 12 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <FileCard
              compact
              name="sunset-landscape.png"
              size={1_420_880}
              thumbnailUrl={demoPhotoDataUri}
              onPreview={() => {}}
              onRemove={() => {}}
            />
            <FileCard
              compact
              name="corrupt-heic-fallback.heic"
              size={2_810_240}
              thumbnailUrl="data:image/png;base64,INVALID"
              onPreview={() => {}}
              onRemove={() => {}}
            />
            <FileCard
              compact
              name="design-spec.pdf"
              size={2_411_520}
              onPreview={() => {}}
              onRemove={() => {}}
            />
            <FileCard
              compact
              name="snapshot-local.webp"
              size={488_120}
              local
              thumbnailUrl={demoPhotoDataUri}
              onPreview={() => {}}
              onRemove={() => {}}
            />
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            <FileCard
              name="architecture-board.jpg"
              size={3_102_000}
              thumbnailUrl={demoPhotoDataUri}
              onPreview={() => {}}
              onOpen={() => {}}
            />
            <FileCard
              name="metrics-q4.xlsx"
              size={94_120}
              onPreview={() => {}}
              onOpen={() => {}}
            />
          </div>
        </div>
      </Section>

      <Section title="24 · User chat bubbles — solid pill with fixed right-side curved tail (EN & AR)">
        <div
          id="showcase-bubbles"
          style={{
            maxWidth: 680,
            padding: '24px 28px',
            borderRadius: 16,
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-base)',
          }}
        >
          <UserMessage
            sessionId="harness-bubbles"
            message={{
              id: 'b-en',
              role: 'user',
              content: "Sure, it's in the release doc.",
              createdAt: 1,
              files: [],
            } as never}
            retryUploadId={null}
            isFirst={false}
            isLast={false}
            busy={false}
            versions={{ ids: [], index: -1 }}
            onSelectVersion={() => {}}
          />
          <UserMessage
            sessionId="harness-bubbles"
            message={{
              id: 'b-ar',
              role: 'user',
              content: 'مرحباً، هذا النص العربي يبقى على نفس الجهة اليمنى مع نفس الذيل المنحني.',
              createdAt: 2,
              files: [],
            } as never}
            retryUploadId={null}
            isFirst={false}
            isLast={true}
            busy={false}
            versions={{ ids: [], index: -1 }}
            onSelectVersion={() => {}}
          />
        </div>
      </Section>

      <Section title="25 · Chat event dividers — dashed, wavy & coral zigzag">
        <div
          id="showcase-dividers"
          style={{
            maxWidth: 680,
            padding: '24px 28px',
            borderRadius: 16,
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-base)',
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          <MemorySavedSeparator memorySaved={{ count: 1, at: Date.now() }} />
          <SessionCompactedSeparator
            compacted={{ rounds: 10, at: Date.now(), summary: 'Older turns summarized cleanly.' }}
          />
          <ModelSwitchSeparator modelName="Nova 3 Max" />
        </div>
      </Section>

      <Section title="26 · Usage dashboard redesign — segmented meter, legend, pace alert & 30-day bar chart">
        <div id="showcase-usage" style={{ maxWidth: 760 }}>
          <UsageIntelligence previewData={demoUsagePreview} />
        </div>
      </Section>

      <Section title="27 · Models settings page — filterable model picker & toggles">
        <div id="showcase-models" style={{ maxWidth: 760 }}>
          <ModelsSettings preview={demoModelsPreview} />
        </div>
      </Section>

      <Section title="28 · Providers — simplified Base URL, API Key & Model view">
        <div
          id="showcase-providers"
          style={{
            maxWidth: 760,
            padding: 20,
            borderRadius: 16,
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-base)',
          }}
        >
          <ProviderCenter />
        </div>
      </Section>

      <Section title="29 · Memory Studio — ChatGPT-style overview & inline Manage list">
        <div
          id="showcase-memory"
          style={{
            maxWidth: 760,
            padding: 24,
            borderRadius: 18,
            border: '1px solid var(--dsw-alias-border-l2)',
            background: 'var(--dsw-alias-bg-base)',
          }}
        >
          <MemoryStudio previewEntries={demoMemoryEntries} />
        </div>
      </Section>

      <Section title="30 · Upgraded Sidebar & collapsed rail">
        <div
          id="showcase-sider"
          style={{
            display: 'flex',
            gap: 20,
            alignItems: 'stretch',
            height: 520,
            maxWidth: 420,
          }}
        >
          <div
            style={{
              width: 260,
              height: '100%',
              borderRadius: 16,
              overflow: 'hidden',
              border: '1px solid var(--dsw-alias-border-l2)',
            }}
          >
            <Sider />
          </div>
          <div
            style={{
              width: 56,
              height: '100%',
              borderRadius: 16,
              overflow: 'hidden',
              border: '1px solid var(--dsw-alias-border-l2)',
              background: 'var(--dsw-specific-sidebar-fill)',
            }}
          >
            <CollapsedSider />
          </div>
        </div>
      </Section>

      <Section title="31 · Redesigned Notifications window">
        <div id="showcase-notifications" style={{ maxWidth: 400 }}>
          <NotificationCenterPreview initialItems={demoNotificationItems} showUpdate />
        </div>
      </Section>

      <Section title="32 · Full-page Sign-In">
        <div id="showcase-signin" style={{ maxWidth: 920 }}>
          <SignInPagePreview />
        </div>
      </Section>

      <div style={{ height: 80 }} />
    </div>
  )
}

const demoNotificationItems: NotificationPreviewItem[] = [
  {
    id: 'n-1',
    type: 'task',
    level: 'success',
    titleText: 'Deep research report ready',
    bodyText: 'Synthesized 14 verified sources into your comparison brief.',
    at: Date.now() - 3 * 60_000,
    read: false,
  },
  {
    id: 'n-2',
    type: 'provider',
    level: 'info',
    titleText: 'Models list synced',
    bodyText: 'Updated pricing and context windows for 6 active models.',
    at: Date.now() - 42 * 60_000,
    read: true,
  },
  {
    id: 'n-3',
    type: 'test',
    level: 'error',
    titleText: 'Provider timeout',
    bodyText: 'Retried request after temporary upstream latency.',
    at: Date.now() - 3 * 3600_000,
    read: true,
  },
]

const demoMemoryEntries: MemoryEntry[] = [
  {
    id: 'mem-demo-1',
    content: 'Prefers concise, direct answers in Arabic or English with zero fluff.',
    category: 'preference',
    createdAt: Date.now() - 86400_000 * 6,
    lastUsedAt: Date.now() - 3600_000,
    useCount: 9,
    baseScore: 0.92,
    source: 'user',
    pinned: true,
  },
  {
    id: 'mem-demo-2',
    content: 'Building Gemo AI chat app with React 19, Vite, and TypeScript.',
    category: 'project',
    createdAt: Date.now() - 86400_000 * 4,
    lastUsedAt: Date.now() - 7200_000,
    useCount: 6,
    baseScore: 0.85,
    source: 'auto',
  },
  {
    id: 'mem-demo-3',
    content: 'Always verify UI with real browser screenshots before pushing to main.',
    category: 'workflow',
    createdAt: Date.now() - 86400_000 * 2,
    lastUsedAt: Date.now() - 1800_000,
    useCount: 4,
    baseScore: 0.88,
    source: 'user',
  },
]

/* ---------- v2.14 visual harness ---------------------------------------------- */

const demoSources: Source[] = [
  { url: 'https://motion.dev/docs/react', title: 'Motion documentation', siteName: 'motion.dev', publishedAt: null, snippet: 'Layout-aware motion for the modern web.', siteIcon: null, index: 1 },
  { url: 'https://www.w3.org/WAI/ARIA/apg/', title: 'WAI accessibility patterns', siteName: 'w3.org', publishedAt: null, snippet: 'ARIA authoring practices guide.', siteIcon: null, index: 2 },
  { url: 'https://developers.cloudflare.com/workers/', title: 'Cloudflare Workers docs', siteName: 'cloudflare.com', publishedAt: null, snippet: 'Serverless at the edge.', siteIcon: null, index: 3 },
  { url: 'https://react.dev/reference/react', title: 'React reference', siteName: 'react.dev', publishedAt: null, snippet: 'The React API reference.', siteIcon: null, index: 4 },
]

const demoAnswer = [
  'Use layout-aware motion for newly appended results [citation:1] and preserve accessible',
  ' disclosure behavior [citation:2] as the list grows. Deployment targets edge workers',
  ' on Cloudflare [citation:3], built with the React reference [citation:4].',
].join(' ')

const CitationsHarness = () => {
  const citations: CitationItem[] = toCitationItems(demoSources)
  return (
    <div style={{ maxWidth: 620 }}>
      <div style={{ border: '1px solid rgba(0,0,0,0.08)', borderRadius: 14, padding: 14 }}>
        <Markdown
          content={demoAnswer}
          loading={false}
          cacheKey="harness-answer"
          citationIdPrefix="harness-a"
          disableLink={false}
          sources={demoSources}
        />
        <div style={{ height: 10 }} />
        <Citations entry="harness-a" citations={citations} />
      </div>
      <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
        <button type="button" onClick={() => focusCitation('harness-a', 'https://react.dev/reference/react')}>
          focus marker 4 (row light-up)
        </button>
        <button type="button" onClick={() => closeCitations('harness-a')}>collapse</button>
      </div>
    </div>
  )
}

const ResearchHarness = () => {
  const [streaming, setStreaming] = useState(true)
  useEffect(() => {
    const timer = setInterval(() => setStreaming(false), 6000)
    return () => clearInterval(timer)
  }, [])
  const reply = {
    id: 'harness-reply',
    role: 'assistant' as const,
    createdAt: Date.now(),
    model: null,
    thinking: false,
    status: 'done' as const,
    blocks: [
      {
        type: 'research_progress' as const,
        id: 'research_harness',
        phase: 'searching' as const,
        queries: ['gemo ai 2026 release notes', 'gemo citations beui design', 'cloudflare workers streaming limits'],
        searched: 2,
        read: 0,
        sources: 9,
        startedAt: Date.now() - 24_000,
        sourceMap: demoSources.map((source) => ({
          title: source.title,
          url: source.url,
          site: source.siteName,
          citedBy: 1,
        })),
      },
      {
        type: 'server_tool_use' as const,
        id: 'srv_harness_1',
        name: 'web_search' as const,
        input: { action: 'search' as const, queries: ['gemo ai 2026 release notes'] },
        caller: { type: 'direct' as const },
        kind: 'search' as const,
      },
      {
        type: 'web_search_tool_result' as const,
        tool_use_id: 'srv_harness_1',
        kind: 'search' as const,
        content: demoSources.map((source) => ({
          type: 'web_search_result' as const,
          title: source.title,
          url: source.url,
          snippet: source.snippet ?? '',
          site_icon: null,
          site_name: source.siteName,
          encrypted_content: '',
          page_age: null,
        })),
      },
    ],
  }
  const view = buildReplyView(reply as never, streaming)
  return (
    <div style={{ maxWidth: 620 }}>
      <div style={{ border: '1px solid rgba(0,0,0,0.08)', borderRadius: 14, padding: 14 }}>
        <ActivityTimeline
          steps={view.steps}
          streaming={streaming}
          variant="compact"
          liveTitle="Thinking"
          messageId="harness-b"
          outcome={undefined}
          renderPassThrough={() => null}
        />
        <Citations entry="harness-b" citations={toCitationItems(view.sources)} defaultOpen />
      </div>
    </div>
  )
}

const vibeSources: Source[] = [
  { url: 'https://www.bbc.com/news', title: 'World | Latest News & Updates | BBC News', siteName: 'BBC News', publishedAt: null, snippet: 'Latest world news.', siteIcon: null, index: 1 },
  { url: 'https://www.aljazeera.com/news/', title: 'Breaking News, World News and Video from Al Jazeera', siteName: 'Al Jazeera', publishedAt: null, snippet: 'World news coverage.', siteIcon: null, index: 2 },
  { url: 'https://abcnews.go.com/international', title: 'International News | World News, Videos & Photos - ABC News', siteName: 'abcnews.com', publishedAt: null, snippet: 'International news.', siteIcon: null, index: 3 },
  { url: 'https://www.npr.org/sections/news/', title: 'News: U.S. and World News Headlines : NPR', siteName: 'NPR', publishedAt: null, snippet: 'News headlines.', siteIcon: null, index: 4 },
  { url: 'https://www.reuters.com/world/', title: 'Reuters world news', siteName: 'reuters.com', publishedAt: '2026-12-18', snippet: 'World news from Reuters.', siteIcon: null, index: 5 },
]

const VibeTimelineHarness = () => {
  const [streaming, setStreaming] = useState(true)
  useEffect(() => {
    const off = setTimeout(() => setStreaming(false), 20000)
    return () => clearTimeout(off)
  }, [])
  const now = Date.now()
  const reply = {
    id: 'harness-vibe',
    role: 'assistant' as const,
    createdAt: now,
    model: null,
    thinking: true,
    status: 'done' as const,
    blocks: [
      { type: 'thinking' as const, thinking: 'I should check the latest news and compose a concise answer.', startedAt: now - 1400, endedAt: now - 400 },
      { type: 'server_tool_use' as const, id: 'srv_vibe', name: 'web_search' as const, input: { action: 'search' as const, queries: ['top world news today'] }, caller: { type: 'direct' as const }, kind: 'search' as const },
      {
        type: 'web_search_tool_result' as const,
        tool_use_id: 'srv_vibe',
        kind: 'search' as const,
        content: vibeSources.map((source) => ({
          type: 'web_search_result' as const,
          title: source.title,
          url: source.url,
          snippet: source.snippet ?? '',
          site_icon: null,
          site_name: source.siteName,
          encrypted_content: '',
          page_age: null,
        })),
      },
      {
        type: 'thinking' as const,
                        thinking:
          'Now answer with the key points and cite the sources.\n\n```ts\nconst answer = craft({ concise: true, cited: true })\n```\n\nCheck each source before citing it.\n\n' +
          'Paragraph one of the live reasoning keeps streaming so the list grows past its cap. '.repeat(6) +
          '\n\n' +
          'Paragraph two keeps the trigger reachable while the reader scrolls down. '.repeat(6),
        startedAt: now - 300,
      },
    ],
  }
  const view = buildReplyView(reply as never, streaming)
  return (
    <div style={{ maxWidth: 620 }}>
      <div style={{ border: '1px solid rgba(0,0,0,0.08)', borderRadius: 14, padding: 14 }}>
        <ActivityTimeline
          steps={view.steps}
          streaming={streaming}
          variant="full"
          liveTitle="Thinking"
          thinkingEnabled
          thinkingActive={streaming}
          thinkingReason="Working through your question · Medium"
          messageId="harness-vibe"
          outcome={undefined}
          renderPassThrough={() => null}
        />
      </div>
    </div>
  )
}

const singleQuestionSpec: InteractiveSpec = {
  kind: 'clarify',
  question: 'Pick one example to try, or write your own.',
  options: [
    { id: 'concise', title: 'Remember that I prefer concise answers' },
    { id: 'monday', title: 'Add to Knowledge that my weekly team meeting is on Monday' },
    { id: 'sundays', title: 'Keep in mind that I go hiking on Sundays' },
  ],
  allowCustom: true,
  skippable: true,
}

const multiStepSpec: InteractiveSpec = {
  kind: 'clarify',
  question: 'Two quick questions',
  options: [],
  steps: [
    {
      id: 'q1',
      question: 'What should I call you?',
      select: 'single',
      options: [
        { id: 'name', title: 'Use my name', description: 'Tell me what to call you' },
        { id: 'skip', title: 'Skip for now', description: 'Answer without a name' },
      ],
      other: true,
      freeText: false,
    },
    {
      id: 'q2',
      question: 'Which answer style do you prefer?',
      select: 'single',
      options: [
        { id: 'short', title: 'Short and direct' },
        { id: 'detail', title: 'Detailed with examples' },
      ],
      other: true,
      freeText: false,
    },
  ],
  allowCustom: true,
  skippable: true,
}

const FenceQuestionHarness = () => {
  const fence = [
    'Here is what I found.',
    '',
    '```gemo-interactive',
    JSON.stringify(singleQuestionSpec),
    '```',
  ].join('\n')
  const spec = interactiveCardsOf(fence)[0] ?? singleQuestionSpec
  return (
    <div style={{ maxWidth: 620 }}>
      <QuestionDock sessionId="harness-fence-session" messageId="harness-fence-msg" spec={spec} />
    </div>
  )
}

const QuestionDockHarness = () => (
  <div style={{ maxWidth: 620, display: 'flex', flexDirection: 'column', gap: 8 }}>
    <QuestionDock sessionId="harness-dock-session" messageId="harness-dock-msg" spec={singleQuestionSpec} />
    <div
      style={{
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: 20,
        padding: '14px 16px',
        color: 'var(--dsw-alias-label-tertiary)',
        fontSize: 14,
      }}
    >
      Ask anything…
    </div>
  </div>
)

const VibeQuestionHarness = () => (
  <div style={{ maxWidth: 620, display: 'flex', flexDirection: 'column', gap: 16 }}>
    <InteractiveProvider sessionId="harness-session" messageId="harness-card-1">
      <InteractiveCards spec={singleQuestionSpec} loading={false} docked />
    </InteractiveProvider>
    <InteractiveProvider sessionId="harness-session" messageId="harness-card-2">
      <InteractiveCards spec={multiStepSpec} loading={false} docked />
    </InteractiveProvider>
  </div>
)

const demoLongPrompt = Array.from(
  { length: 16 },
  (_, i) => `Requirement ${i + 1}: keep the chat reading column calm, legible, and fast across desktop and mobile viewports.`
).join('\n')

const TurnAndFoldHarness = () => {
  const scrollRef = useRef<HTMLDivElement>(null)
  const msgs = [
    { id: 't1', role: 'user' as const, content: 'Outline a minimal reading rhythm for long technical chats', createdAt: 1, files: [] },
    { id: 't2', role: 'user' as const, content: demoLongPrompt, createdAt: 2, files: [] },
    { id: 't3', role: 'user' as const, content: 'How should huge pasted snippets attach cleanly?', createdAt: 3, files: [] },
    { id: 't4', role: 'user' as const, content: 'Keep RTL alignment accurate when mixing Arabic and code', createdAt: 4, files: [] },
  ]
  const turns = extractUserTurns(msgs)
  return (
    <div
      style={{
        position: 'relative',
        maxWidth: 752,
        height: 380,
        border: '1px solid var(--dsw-alias-border-l2)',
        borderRadius: 16,
        overflow: 'hidden',
        background: 'var(--dsw-alias-bg-base)',
      }}
    >
      <div
        ref={scrollRef}
        style={{ height: '100%', overflowY: 'auto', padding: '16px 44px 16px 20px', scrollbarWidth: 'none' }}
      >
        {msgs.map((m, idx) => (
          <UserMessage
            key={m.id}
            sessionId="harness-turns"
            message={m as never}
            retryUploadId={null}
            isFirst={idx === 0}
            isLast={idx === msgs.length - 1}
            busy={false}
            versions={{ ids: [], index: -1 }}
            onSelectVersion={() => {}}
          />
        ))}
      </div>
      <TurnScrubber turns={turns} scrollRef={scrollRef} />
    </div>
  )
}

const QueuedSendTrayHarness = () => {
  useEffect(() => {
    enqueueQueuedSend('harness-queued-session', {
      text: 'مميي',
      attachments: [],
      skill: null,
    })
  }, [])
  return (
    <div style={{ maxWidth: 752, padding: '16px 0' }}>
      <ChatInput sessionId="harness-queued-session" />
    </div>
  )
}

const demoPolishMarkdown = [
  '> [!NOTE]',
  '> Results combine 13 parallel engines with canonical URL deduplication and dynamic freshness weighting.',
  '',
  '> [!TIP]',
  '> Hover the table below to copy clean **Markdown** or **CSV** directly.',
  '',
  '> Plain blockquotes remain calm and unboxed with a hairline inline-start rule.',
  '',
  '| Engine | Focus | Date signal |',
  '| --- | --- | --- |',
  '| Europe PMC | Biomedical literature | `firstPublicationDate` |',
  '| arXiv | AI, CS & physics preprints | Atom `<published>` |',
  '| OpenAlex | Citation-ranked scholarly graph | `publication_year` |',
  '',
  '- [x] ترتيب القائمة العربية باتجاه منطقي سليم',
  '- [x] فصل شريط الإرسال المؤجّل فوق صندوق الكتابة',
  '- [ ] تحسينات إضافية حسب المراجعة البصرية',
].join('\n')

const demoPhotoDataUri =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 120 120'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' y1='0' x2='0' y2='1'%3E%3Cstop offset='0%25' stop-color='%231d3557'/%3E%3Cstop offset='55%25' stop-color='%23457b9d'/%3E%3Cstop offset='100%25' stop-color='%23f4a261'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='120' height='120' fill='url(%23g)'/%3E%3Ccircle cx='82' cy='46' r='16' fill='%23ffe8b6' opacity='0.92'/%3E%3Cpath d='M0 88 Q30 62 60 80 T120 74 V120 H0 Z' fill='%23112233'/%3E%3Cpath d='M0 98 Q42 78 78 96 T120 92 V120 H0 Z' fill='%230b1622'/%3E%3C/svg%3E"

const demoTypesetMarkdown = [
  '## Faster tables in 2.4',
  '',
  'Large tables now render only the rows in view. A list of **50,000 orders** opens in under 100 ms, and sorting no longer blocks typing.',
  '',
  '### What changed',
  '',
  '- The header stays in view while you scroll.',
  '- Column widths come from `minmax()`, so long names wrap.',
  '- Filters run off the main thread.',
  '',
  '> We moved from 18 dropped frames to none on a mid-range phone.',
  '',
  '| Rows | Before | After |',
  '| --- | --- | --- |',
  '| 5,000 | 240 ms | 38 ms |',
  '| 50,000 | 2.1 s | 92 ms |',
].join('\n')

const MarkdownPolishHarness = () => (
  <div style={{ maxWidth: 752 }}>
    <Markdown
      content={demoPolishMarkdown}
      loading={false}
      cacheKey="harness-md-polish"
      disableLink
    />
  </div>
)

const demoUsagePreview: UsagePreviewData = {
  used: 1705,
  limit: 4000,
  unitLabel: 'included credits',
  remainingText: '2,295 left',
  resetLabel: 'resets in 20 days',
  projected: 4459,
  alertThresholdPct: 80,
  paceWarning: "At this pace you'll run out around Oct 24, 4 days before your credits reset.",
  primaryActionLabel: 'Turn on extra usage',
  secondaryActionLabel: 'See plans',
  models: [
    { model: 'Nova 3', value: 980, percent: 57 },
    { model: 'Atlas 2', value: 420, percent: 25 },
    { model: 'Nova 3 Mini', value: 230, percent: 14 },
    { model: 'Embeddings', value: 75, percent: 4 },
  ],
  dailySeries: [
    { dateLabel: 'Sep 28', value: 190, state: 'past' },
    { dateLabel: 'Sep 29', value: 228, state: 'past' },
    { dateLabel: 'Sep 30', value: 172, state: 'past' },
    { dateLabel: 'Oct 1', value: 112, state: 'past' },
    { dateLabel: 'Oct 2', value: 96, state: 'past' },
    { dateLabel: 'Oct 3', value: 214, state: 'past' },
    { dateLabel: 'Oct 4', value: 144, state: 'past' },
    { dateLabel: 'Oct 5', value: 128, state: 'past' },
    { dateLabel: 'Oct 6', value: 112, state: 'past' },
    { dateLabel: 'Oct 7', value: 132, state: 'past' },
    { dateLabel: 'Oct 8', value: 60, state: 'today' },
    ...Array.from({ length: 19 }, (_, idx) => ({
      dateLabel: `Oct ${idx + 9}`,
      value: 133,
      state: 'projected' as const,
    })),
  ],
  todayValue: 60,
  evenPace: 133,
  rangeStart: 'Sep 28',
  rangeEnd: 'Oct 27',
  footnote: 'Sep 28 – Oct 28. Projections use your last 7 days.',
}

const demoModelsPreview: ModelsPreviewConfig = {
  activeProviderId: 'hexa',
  activeModelId: 'nova-3',
  pinnedMap: {
    hexa: ['nova-3', 'nova-3-mini'],
  },
  disabledMap: {
    atlas: ['atlas-2-lite'],
  },
  providers: [
    {
      id: 'hexa',
      name: 'Hexa',
      baseUrl: 'https://api.hexa.ai/v1',
      kind: 'openai',
      builtIn: false,
      apiKey: 'demo',
      createdAt: 1,
      modelsFetchedAt: 1,
      defaultModel: 'nova-3',
      models: [
        {
          id: 'nova-3',
          name: 'Nova 3',
          ownedBy: 'Hexa',
          ready: true,
          contextLength: 200_000,
          maxOutputTokens: 16_384,
          inputModalities: ['text', 'image'],
          outputModalities: ['text', 'reasoning'],
          streaming: true,
          pricing: { prompt: 1.5, cachedPrompt: null, completion: 6.0 },
          rateLimitPerMinute: null,
        },
        {
          id: 'nova-3-mini',
          name: 'Nova 3 Mini',
          ownedBy: 'Hexa',
          ready: true,
          contextLength: 128_000,
          maxOutputTokens: 8_192,
          inputModalities: ['text'],
          outputModalities: ['text', 'reasoning'],
          streaming: true,
          pricing: { prompt: 0.2, cachedPrompt: null, completion: 0.8 },
          rateLimitPerMinute: null,
        },
        {
          id: 'nova-3-max',
          name: 'Nova 3 Max',
          ownedBy: 'Hexa',
          ready: true,
          contextLength: 1_000_000,
          maxOutputTokens: 32_768,
          inputModalities: ['text', 'image'],
          outputModalities: ['text', 'reasoning'],
          streaming: true,
          pricing: { prompt: 8.0, cachedPrompt: null, completion: 32.0 },
          rateLimitPerMinute: null,
        },
      ],
    },
    {
      id: 'atlas',
      name: 'Atlas',
      baseUrl: 'https://api.atlas.ai/v1',
      kind: 'openai',
      builtIn: false,
      apiKey: 'demo',
      createdAt: 2,
      modelsFetchedAt: 2,
      defaultModel: 'atlas-2',
      models: [
        {
          id: 'atlas-2',
          name: 'Atlas 2',
          ownedBy: 'Atlas',
          ready: true,
          contextLength: 256_000,
          maxOutputTokens: 16_384,
          inputModalities: ['text', 'image'],
          outputModalities: ['text', 'reasoning'],
          streaming: true,
          pricing: { prompt: 3.0, cachedPrompt: null, completion: 12.0 },
          rateLimitPerMinute: null,
        },
        {
          id: 'atlas-2-fast',
          name: 'Atlas 2 Fast',
          ownedBy: 'Atlas',
          ready: true,
          contextLength: 128_000,
          maxOutputTokens: 8_192,
          inputModalities: ['text'],
          outputModalities: ['text'],
          streaming: true,
          pricing: { prompt: 0.15, cachedPrompt: null, completion: 0.6 },
          rateLimitPerMinute: null,
        },
        {
          id: 'atlas-2-lite',
          name: 'Atlas 2 Lite',
          ownedBy: 'Atlas',
          ready: true,
          contextLength: 64_000,
          maxOutputTokens: 4_096,
          inputModalities: ['text'],
          outputModalities: ['text'],
          streaming: true,
          pricing: { prompt: 0.08, cachedPrompt: null, completion: 0.3 },
          rateLimitPerMinute: null,
        },
      ],
    },
  ],
}

const mount = () => {
  const host = document.createElement('div')
  host.id = 'design-harness-root'
  document.body.appendChild(host)
  createRoot(host).render(<Harness />)
}

mount()
