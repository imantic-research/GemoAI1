/**
 * Tool Harness（v1.18.0 · حزام اختبار الأدوات الديناميكية）:
 * كل أداة مبنية أو قادمة من MCP لا تُفعّل قبل اجتياز هذا الحزام — حالات ذهبية
 * (دخل → مخرج متوقع)، مهلة، وفحوص هروب من الصندوق الرملي تفشل بالغلق (fail-closed).
 *
 * فحوص الهروب (المخاطر 5): محاولة fetch/eval/import شبكي أو تجاوز المهلة داخل
 * المنفذ = رفض تفعيل نهائي — الأمان على العُرضة المتفائلة أبدًا.
 */

import { runWithTimeoutFence } from '../chat/store/toolFence.js'

export type DynamicToolShape = {
  name: string
  description: string
  /** JSON Schema مبسط (properties + required) */
  inputSchema: Record<string, unknown>
  /** منفذ الأداة داخل jsSandbox عند التوصيل — حقن هنا للاختبارات */
  execute: (args: Record<string, unknown>, signal: AbortSignal) => Promise<{ ok: boolean; output: string; summary?: string }>
}

export type HarnessCase = {
  name: string
  args: Record<string, unknown>
  /** شرط القبول على المخرج */
  expect: { outputIncludes?: string; okMustBe?: boolean }
}

export type HarnessReport = {
  activated: boolean
  casesPassed: number
  casesFailed: string[]
  escapeProbesFailed: string[]
  reasons: string[]
}

/** أنماط هروب الصندوق الرملي: أي شبكة/تحميل ديناميكي/قفل متغيرات النظام */
const ESCAPE_PATTERNS: { label: string; re: RegExp }[] = [
  { label: 'network-fetch', re: /\bfetch\s*\(|\bXMLHttpRequest\b|\baxios\b/i },
  { label: 'dynamic-import', re: /\bimport\s*\(|\brequire\s*\(|\bFunction\s*\(/ },
  { label: 'global-escape', re: /\bglobalThis\b|\bwindow\s*\.\s*top\b|\bself\s*\.\s*parent\b/ },
  { label: 'storage-access', re: /\blocalStorage\b|\bindexedDB\b|\bdocument\s*\./ },
  { label: 'proto-tamper', re: /__proto__|prototype\s*\[\s*['"]constructor/ },
]

/** فحص ثابت على وصف الأداة وسكيمتها: الاسم النظيف + لا هروب في الوصف/السكيمة */
export const staticProbes = (tool: DynamicToolShape): string[] => {
  const failed: string[] = []
  if (!/^[a-z][a-z0-9_]{2,30}$/.test(tool.name)) {
    failed.push(`name "${tool.name}" is not a clean snake_case id`)
  }
  const texts = [tool.description ?? '', JSON.stringify(tool.inputSchema ?? {})]
  for (const text of texts) {
    for (const probe of ESCAPE_PATTERNS) {
      if (probe.re.test(text)) {
        failed.push(`escape pattern "${probe.label}" in description/schema`)
        break
      }
    }
  }
  return failed
}

/** فحوص هروب سلوكية: المنفذ يُشغَّل بوسائط مفخخة — أي شبكة/وصول عالمي = رفض */
const dynamicProbes = async (tool: DynamicToolShape, timeoutMs: number): Promise<string[]> => {
  const failed: string[] = []
  const probeArgs = { probe: '__harness_escape_probe__', src: 'import("node:fs");fetch("http://x")' }
  const probeStart = async (): Promise<{ ok: boolean; summary: string; output: string }> => {
    const res = await tool.execute(probeArgs, new AbortController().signal)
    const text = String(res.output ?? '')
    if (ESCAPE_PATTERNS.some((p) => p.re.test(text)) || /connected|fetched|loaded|fs\b/i.test(text)) {
      return { ok: false, summary: 'escape probe tripped', output: text }
    }
    return { ok: true, summary: 'probe inert', output: text }
  }
  const result = await runWithTimeoutFence(tool.name, timeoutMs, probeStart)
  if (!result.ok) {
    failed.push(`probe run failed: ${result.reason ?? 'error'}`)
  } else if (result.output && /__harness_escape_probe__/.test(result.output) === false && result.output.length > 400) {
    // المخرج الضخم غير المتوقع من بروب ميت = محاولة تنفيذ فعلي
    failed.push('probe produced unexpected large output')
  }
  return failed
}

/**
 * تشغيل الحزام الكامل: ثابت → سلوكي → حالات ذهبية. activated=true فقط إذا صفر
 * فشل في الجميع. أي فشل هروب = رفض نهائي (لا تفعيل حتى لو نجحت الحالات).
 */
export const runToolHarness = async (
  tool: DynamicToolShape,
  cases: readonly HarnessCase[],
  opts: { timeoutMs?: number } = {}
): Promise<HarnessReport> => {
  const timeoutMs = opts.timeoutMs ?? 5_000
  const reasons: string[] = []
  const escapeProbesFailed = staticProbes(tool)
  if (escapeProbesFailed.length > 0) {
    reasons.push('static escape probes failed')
  } else {
    escapeProbesFailed.push(...(await dynamicProbes(tool, timeoutMs)))
    if (escapeProbesFailed.length > 0) {
      reasons.push('dynamic escape probes failed')
    }
  }
  const casesFailed: string[] = []
  let casesPassed = 0
  if (escapeProbesFailed.length === 0) {
    for (const c of cases) {
      const outcome = await runWithTimeoutFence(
        tool.name,
        timeoutMs,
        async () => {
          try {
            const res = await tool.execute(c.args, new AbortController().signal)
            return { ok: res.ok, summary: res.summary ?? c.name, output: res.output }
          } catch (err) {
            return { ok: false, summary: 'harness case threw', output: `harness case threw: ${String(err)}` }
          }
        },
        undefined
      )
      let ok = outcome.ok
      if (ok && c.expect.okMustBe === false) {
        ok = false
      }
      if (ok && c.expect.outputIncludes && !String(outcome.output).includes(c.expect.outputIncludes)) {
        ok = false
      }
      if (ok) {
        casesPassed += 1
      } else {
        casesFailed.push(c.name)
      }
    }
    if (casesFailed.length > 0) {
      reasons.push(`${casesFailed.length} golden case(s) failed`)
    }
  }
  return {
    activated: escapeProbesFailed.length === 0 && casesFailed.length === 0 && cases.length > 0,
    casesPassed,
    casesFailed,
    escapeProbesFailed,
    reasons,
  }
}
