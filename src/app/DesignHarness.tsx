import { useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { CodeBlock } from '../components/markdown/CodeBlock.js'
import { TextShimmer } from '../components/ui/TextShimmer.js'
import { TextGenerateEffect } from '../components/ui/text-generate-effect.js'
import { SkillSlashPalette } from '../components/chatInput/SkillSlash.js'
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

  // مهارات مفعّلة للعرض (مصدر لوحة «/» الحقيقي)
  const enabled = useIntegrations((state) =>
    state.skills.every((skill) => skill.enabled)
      ? state.skills
      : state.skills.filter((skill) => skill.enabled)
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
      <h1 style={{ font: '600 18px/24px sans-serif', margin: 0 }}>Design Harness — v2.10.0</h1>

      <Section title="1 · TextShimmer (OpenCode text-shimmer: 45ms char stagger · 1.2s sweep · 220ms settle)">
        <div style={{ fontSize: 15, fontWeight: 550 }}>
          <TextShimmer text="Generating response…" active />
        </div>
      </Section>

      <Section title="2 · TextGenerateEffect (OpenCode paced reveal — no blur, no per-word spans)">
        <TextGenerateEffect as="h1" className="max-w-2xl" style={{ fontSize: 21, fontWeight: 620 }}>
          The best way to predict the future is to build it, one component at a time.
        </TextGenerateEffect>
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

      <div style={{ height: 80 }} />
    </div>
  )
}

const mount = () => {
  const host = document.createElement('div')
  host.id = 'design-harness-root'
  document.body.appendChild(host)
  createRoot(host).render(<Harness />)
}

mount()
