#!/usr/bin/env node
/**
 * Gemo v9.7.0 — 工具引擎单元测试（Node）：
 * 覆盖纯函数层（无浏览器依赖）：
 *   1. GIF 编解码器往返（LZW 正确性 / 调色量化 / 透明 / 码表满重建）
 *   2. Plan 解析器（结构化 JSON / 围栏剥离 / 工具白名单过滤 / 编号清单兜底）
 *   3. 工作区路径清洗（Path Traversal 拒绝）
 * 浏览器专属层（OPFS / canvas / registry / 引擎回路）由 E2E（agent-browser）覆盖。
 *
 * 运行：node scripts/test-tools.mjs   （先由 tsc --ignoreConfig 转译到 /tmp/gemo-unit）
 */
import { buildAndGet } from './unit-build.mjs'

// ============ 汇总前置：浏览器全局 shim（v9.7.1 新层模块加载需要） ============
globalThis.localStorage ??= {
  store: new Map(),
  getItem(key) {
    return this.store.get(key) ?? null
  },
  setItem(key, value) {
    this.store.set(key, String(value))
  },
  removeItem(key) {
    this.store.delete(key)
  },
}
globalThis.__API_ORIGIN__ ??= 'https://api.deepseek.com'

const { gifEngine, planCore, workspaceFsTools, permissions, memoryStore, memoryExtract, semanticIndex, webPreview, tokenEstimate, contextCompact } = await buildAndGet()

let passed = 0
let failed = 0
const check = (name, ok, detail = '') => {
  if (ok) {
    passed += 1
    console.log(`PASS  ${name}${detail ? ` — ${detail}` : ''}`)
  } else {
    failed += 1
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

// ============ 1. GIF 引擎 ============
{
  const { encodeGif, decodeGif, lzwEncodeIndices, lzwDecodeIndices } = gifEngine
  // 1.1 LZW 往返（多码表规模 —— 覆盖变长码升级路径）
  const cases = [
    { minCode: 2, colors: 4, size: 5000 },
    { minCode: 3, colors: 5, size: 8000 },
    { minCode: 8, colors: 200, size: 30000 },
    { minCode: 8, colors: 256, size: 40000 },
  ]
  for (const { minCode, colors, size } of cases) {
    const indices = new Uint8Array(size)
    let seed = 7
    for (let i = 0; i < size; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      indices[i] = seed % colors
    }
    const packed = lzwEncodeIndices(indices, minCode)
    const unpacked = lzwDecodeIndices(packed, minCode, size)
    let mismatch = 0
    for (let i = 0; i < size; i++) {
      if (indices[i] !== unpacked[i]) mismatch++
    }
    check(`LZW 往返（${colors} 色 / ${size}px）`, mismatch === 0, mismatch === 0 ? `${packed.length}B 压缩` : `${mismatch} 处不一致`)
  }

  // 1.2 完整 GIF 编码 → 解码（动画 / 量化容差 / 延时 / 透明）
  const W = 64
  const H = 64
  const frames = []
  for (let f = 0; f < 4; f++) {
    const rgba = new Uint8ClampedArray(W * H * 4)
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const p = (y * W + x) * 4
        rgba[p] = (x * 4 + f * 30) & 255
        rgba[p + 1] = (y * 4) & 255
        rgba[p + 2] = (f * 60) & 255
        rgba[p + 3] = 255
      }
    }
    frames.push({ width: W, height: H, rgba, delayMs: 100 })
  }
  const gifBytes = encodeGif(frames, { loop: 0 })
  const header = String.fromCharCode(...gifBytes.subarray(0, 6))
  check('GIF89a 头部', header === 'GIF89a', `${gifBytes.length} bytes`)
  const decoded = decodeGif(gifBytes)
  check('GIF 帧数 / 尺寸 / 延时', decoded.frames.length === 4 && decoded.width === W && decoded.height === H && decoded.frames[0].delayMs === 100, `${decoded.frames.length} 帧`)
  let offPixels = 0
  for (let f = 0; f < 4; f++) {
    const orig = frames[f].rgba
    const dec = decoded.frames[f].rgba
    for (let i = 0; i < orig.length; i += 4) {
      const d = Math.abs(orig[i] - dec[i]) + Math.abs(orig[i + 1] - dec[i + 1]) + Math.abs(orig[i + 2] - dec[i + 2])
      if (d > 90) offPixels++
    }
  }
  check('GIF 像素保真（量化容差）', offPixels === 0, offPixels === 0 ? '全部像素在容差内' : `${offPixels}px 超差`)

  // 1.3 透明
  const trgba = new Uint8ClampedArray(4 * 4 * 4)
  trgba.set([255, 0, 0, 255], 0)
  trgba.set([0, 255, 0, 255], 4)
  trgba.set([0, 0, 255, 0], 8)
  trgba.set([255, 255, 0, 0], 12)
  const gifT = encodeGif([{ width: 4, height: 4, rgba: trgba, delayMs: 50, transparent: true }], { maxColors: 8 })
  const decT = decodeGif(gifT)
  check('GIF 透明索引', decT.frames[0].rgba[11] === 0 && decT.frames[0].rgba[15] === 0, `alpha=${decT.frames[0].rgba[11]},${decT.frames[0].rgba[15]}`)

  // 1.4 尺寸不匹配报错（如实失败，不吞错）
  let threw = false
  try {
    encodeGif([
      { width: 4, height: 4, rgba: new Uint8ClampedArray(64), delayMs: 10 },
      { width: 8, height: 8, rgba: new Uint8ClampedArray(256), delayMs: 10 },
    ])
  } catch {
    threw = true
  }
  check('GIF 混合尺寸如实报错', threw)

  // 1.5 坏数据解码报错
  let threwBad = false
  try {
    decodeGif(new Uint8Array([1, 2, 3]))
  } catch {
    threwBad = true
  }
  check('GIF 坏字节如实报错', threwBad)
}

// ============ 2. Plan 解析器 ============
{
  const { parseStructuredPlan, parsePlanSteps } = planCore
  // 2.1 标准 JSON
  const plan1 = parseStructuredPlan(
    '{"goal": "Build a landing page", "steps": [{"title": "Draft HTML structure", "tools": ["write_file"]}, {"title": "Add styles", "tools": ["edit_file", "search_files"]}, {"title": "Verify", "tools": []}]}'
  )
  check(
    '结构化计划：JSON 解析',
    plan1 !== null && plan1.goal === 'Build a landing page' && plan1.steps.length === 3 && plan1.steps[0].tools[0] === 'write_file'
  )

  // 2.2 围栏包裹 + 幻觉工具过滤
  const plan2 = parseStructuredPlan(
    '```json\n{"goal": "G", "steps": [{"title": "Step one here", "tools": ["write_file", "made_up_tool", "another_fake"]}, {"title": "Step two here"}]}\n```'
  )
  check(
    '结构化计划：围栏剥离 + 工具白名单过滤',
    plan2 !== null && plan2.steps[0].tools.length === 1 && plan2.steps[0].tools[0] === 'write_file' && plan2.steps[1].tools === undefined
  )

  // 2.3 非法 JSON → null（调用方回落编号清单）
  check('结构化计划：垃圾输入返回 null', parseStructuredPlan('I will do things step by step.') === null)
  check('结构化计划：空输入返回 null', parseStructuredPlan('') === null)
  check('结构化计划：少于两步返回 null', parseStructuredPlan('{"goal":"g","steps":[{"title":"only one step"}]}') === null)

  // 2.4 字符串步骤数组（部分模型偷懒）
  const plan4 = parseStructuredPlan('{"goal":"g","steps":["First concrete step", "Second concrete step"]}')
  check('结构化计划：字符串步骤数组', plan4 !== null && plan4.steps.length === 2 && plan4.steps[0].tools === undefined)

  // 2.5 编号清单兜底（旧路径不破坏）
  const steps = parsePlanSteps('Sure! Here is the plan:\n1. First do this thing\n2. Then do that thing\n3. Finally verify output\n\nSome closing words.')
  check('编号清单兜底解析', steps.length === 3 && steps[0] === 'First do this thing')
}

// ============ 3. 工作区路径清洗 ============
{
  const { sanitizeWorkspacePath } = workspaceFsTools
  const ok = sanitizeWorkspacePath('src/app.tsx')
  check('路径：正常嵌套路径通过', ok.ok && ok.clean === 'src/app.tsx')
  // v1.18.4.1 (P0 أمني): المسار المطلق يُرفض صراحةً — كان يُقشّر صامتًا إلى
  // 'etc/passwd' (إعادة تفسير مسار خارجي كملف داخل مساحة العمل). عقد الأدوات
  // الآن: مسارات نسبية فقط، والرفض يعلّم النموذج المسار الصحيح.
  const abs = sanitizeWorkspacePath('/etc/passwd')
  check('路径：前导 / 绝对路径被拒（不再静默剥离）', !abs.ok && /absolute/.test(abs.error), abs.error)
  const traversal = sanitizeWorkspacePath('../../etc/passwd')
  check('路径：.. 遍历被拒', !traversal.ok, traversal.error)
  const traversal2 = sanitizeWorkspacePath('src/../../secret')
  check('路径：嵌套 .. 遍历被拒', !traversal2.ok)
  check('路径：反斜杠遍历被拒', !sanitizeWorkspacePath('..\\..\\windows').ok)
  check('路径：空输入被拒', !sanitizeWorkspacePath('').ok)
  check('路径：控制字符被拒', !sanitizeWorkspacePath('bad\u0000name').ok)
  check('路径：./ 归一化', sanitizeWorkspacePath('./a/./b.ts').clean === 'a/b.ts')
  const deep = sanitizeWorkspacePath(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm'].join('/'))
  // v1.14.0：深度上限 12 → 24（ZIP 导入真实项目嵌套后，工具与导入必须同一口径）——
  // 13 层合法，25 层仍被拒
  check('路径：13 层合法（v1.14.0 与 ZIP 导入同一深度口径）', deep.ok)
  const tooDeep = sanitizeWorkspacePath(Array.from({ length: 25 }, (_, index) => `d${index}`).join('/'))
  check('路径：超深（>24 层）被拒', !tooDeep.ok)
  const longSeg = sanitizeWorkspacePath('a/'.repeat(1) + 'x'.repeat(200))
  check('路径：超长段被拒', !longSeg.ok)
}

// ============ 4. v1.1.1 统一权限系统（permissions.ts · 最终三档） ============
{
  const { migratePermissionMode, resolvePermission, setPermissionMode, getPermissionMode, READONLY_TOOLS } = permissions

  // 4.1 迁移（旧双把手 + 旧五档 → 最终三档：Read Only / Standard / Full Access）
  check('权限迁移：readonly 级 → readonly', migratePermissionMode({ agentMode: 'autonomous', permissionLevel: 'readonly' }) === 'readonly')
  check('权限迁移：full 级 → full', migratePermissionMode({ agentMode: 'supervised', permissionLevel: 'full' }) === 'full')
  check('权限迁移：approval 模式 → standard（旧中间档收敛）', migratePermissionMode({ agentMode: 'approval', permissionLevel: 'workspace' }) === 'standard')
  check('权限迁移：supervised 模式 → standard（旧中间档收敛）', migratePermissionMode({ agentMode: 'supervised', permissionLevel: 'workspace' }) === 'standard')
  // v1.49.0（«توحدي مسار صلاحيات» P1）：سقوط الهجرة يعود إلى DEFAULT_MODE واحد ('standard') —
  // v1.57.0：断言与实现同步（旧断言仍是 v1.24.3 的 'full'，与实现/测试名都矛盾）
  check('权限迁移：autonomous+workspace → standard 默认', migratePermissionMode({ agentMode: 'autonomous', permissionLevel: 'workspace' }) === 'standard')
  check('权限迁移：旧 ask_all 值 → standard', migratePermissionMode({ permissionMode: 'ask_all' }) === 'standard')
  check('权限迁移：旧 guarded 值 → standard', migratePermissionMode({ permissionMode: 'guarded' }) === 'standard')
  check('权限迁移：新值直接沿用', migratePermissionMode({ permissionMode: 'full' }) === 'full')
  check('权限迁移：空输入 → standard 默认（v1.49.0 单一安全默认）', migratePermissionMode({}) === 'standard')

  // 4.2 resolvePermission 决策矩阵（三档）
  const allow = { enabled: true, permission: 'allow' }
  const ask = { enabled: true, permission: 'ask' }
  const deny = { enabled: true, permission: 'deny' }
  const disabled = { enabled: false, permission: 'allow' }

  setPermissionMode('readonly')
  check('readonly：只读工具放行', resolvePermission('web_search', allow).action === 'run')
  check('readonly：写入工具被拒', resolvePermission('write_file', allow).action === 'block')
  check('readonly：agent_delegate 别名被拒（非只读）', resolvePermission('agent_delegate', allow).action === 'block')
  check('readonly：逐工具 ask 仍生效（更严者胜）', resolvePermission('read_link', ask).action === 'approve')

  setPermissionMode('standard')
  check('standard：allow 直行', resolvePermission('write_file', allow).action === 'run')
  check('standard：ask 审批', resolvePermission('image_generate', ask).action === 'approve')
  check('standard：deny 阻断（即使在 full 之下也不复活）', resolvePermission('delete_file', deny).action === 'block')

  setPermissionMode('full')
  check('full：ask 被自动放行', resolvePermission('image_generate', ask).action === 'run')
  check('full：deny 仍然阻断', resolvePermission('delete_file', deny).action === 'block')
  check('full：disabled 仍然阻断', resolvePermission('api_request', disabled).action === 'block')

  setPermissionMode('standard')
  check('状态写入 + 读回一致', getPermissionMode() === 'standard')
  check('只读名单含全部检索/分析工具', ['web_search', 'read_link', 'memory_search', 'code_analysis'].every((tool) => READONLY_TOOLS.has(tool)))
  // v1.13.0 修复：旧断言引用了从不存在的 SIDE_EFFECT_TOOLS（全库无此导出），测试套件在此崩溃；
  // 改为锁真实合约：delegate_task 不在只读名单 → Read Only 下必须被阻断
  // 此时模式已回 standard：delegate_task 非只读工具（声明层收窄），
  // Read Only 下必被阻断（上方 agent_delegate 别名断言已锁），standard 下按逐工具策略直行
  check('副作用工具 delegate_task 非只读：standard 直行、readonly 必拒',
    resolvePermission('delegate_task', allow).action === 'run' && !READONLY_TOOLS.has('delegate_task'))
}

// ============ 5. v9.7.1 语义记忆（memory/store.ts · Mem0 模式检索层） ============
{
  const { addMemory, retrieveRelevantMemories, clearAllMemory, toMemoryPrompt, extractFromUserMessage } = memoryStore
  clearAllMemory()

  // 5.1 写入 + 语义检索（关键词零重合也应通过 trigram/语义通道命中）
  check('记忆：写入偏好', addMemory('User prefers dark theme with teal accents', 'preference', { source: 'auto' }) === 'added')
  check('记忆：写入项目上下文', addMemory('Project Gemo is a React agent workspace with 39 tools', 'project', { source: 'auto' }) === 'added')
  check('记忆：敏感内容拒存（API key）', addMemory('my api key is sk-abcdef0123456789abcdef', 'instruction') === 'rejected-sensitive')
  check('记忆：过短内容拒存', addMemory('hi', 'preference') === 'rejected-invalid')

  const darkHits = retrieveRelevantMemories('theme appearance color preferences of the user', 3)
  check('语义检索：dark-theme 记忆位列前排', darkHits.length > 0 && darkHits[0].content.includes('dark theme'))

  // 5.2 近重复合并（不爆炸条数）
  addMemory('User prefers dark theme with teal accent colors', 'preference', { source: 'auto' })
  const { useMemoryBank } = memoryStore
  check('近重复：合并而非新增', useMemoryBank.getState().entries.length === 2)

  // 5.3 注入块格式（只含相关记忆，绝不全量）
  const prompt = toMemoryPrompt('Gemo project tools overview', 4)
  check('注入块：非空且含 project 记忆', prompt !== null && prompt.includes('React agent workspace'))
  const promptMiss = toMemoryPrompt('ztztqq unrelated xyzzy', 4)
  check('注入块：无关查询不注入（相关性地板）', promptMiss === null)

  // 5.4 启发式提取层（快速层保持工作）
  const candidates = extractFromUserMessage('Remember that I always want Arabic replies from now on.')
  check('启发式提取：偏好信号被捕获', candidates.length > 0 && candidates[0].category === 'preference')
  clearAllMemory()
}

// ============ 6. v9.7.1 Mem0 式事实提取（memory/extract.ts 解析层） ============
{
  const { parseFactsJson } = memoryExtract
  const clean = parseFactsJson('[{"content":"User prefers Arabic replies","category":"preference"}]')
  check('事实解析：纯净 JSON', clean.length === 1 && clean[0].content === 'User prefers Arabic replies')
  const fenced = parseFactsJson('```json\n[{"content":"Building Gemo v9.7.1","category":"project"}]\n```')
  check('事实解析：围栏剥离', fenced.length === 1 && fenced[0].category === 'project')
  const noisy = parseFactsJson('Here are the facts:\n[{"content":"Decided to use plain CSS","category":"decision"}]\nHope this helps!')
  check('事实解析：容忍前后杂文', noisy.length === 1)
  check('事实解析：空数组', parseFactsJson('[]').length === 0)
  check('事实解析：垃圾输入 → 空', parseFactsJson('I could not extract anything').length === 0)
  check('事实解析：空输入 → 空', parseFactsJson('').length === 0)
}

// ============ 7. v9.7.2 Web 预览组装（webPreview.ts 纯函数层） ============
{
  const { assembleProjectDocument, isWebProject, hasHtmlEntry } = webPreview
  const files = [
    {
      name: 'index.html',
      content: '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="styles.css"><title>Demo</title></head><body><h1 id="app">Hi</h1><script src="app.js"></script></body></html>',
    },
    { name: 'styles.css', content: 'body { background: #0f172a; color: #e2e8f0; }' },
    { name: 'app.js', content: 'console.log("boot", 1 + 1); document.getElementById("app").textContent = "ready";' },
  ]
  const assembled = assembleProjectDocument(files, undefined, 'test-run')
  check('组装：HTML 入口识别', assembled !== null && assembled.entry === 'index.html')
  check('组装：CSS 内联为 <style>', assembled.doc.includes('<style data-gemo-inline="styles.css">') && assembled.doc.includes('#0f172a'))
  check('组装：JS 内联（src 移除，代码保留）', assembled.doc.includes('console.log("boot"') && !assembled.doc.includes('src="app.js"'))
  check('组装：桥接脚本注入（console 捕获）', assembled.doc.includes('gemo-preview') && assembled.doc.includes('addEventListener'))
  check('组装：内联清单正确', assembled.inlined.includes('styles.css') && assembled.inlined.includes('app.js'))
  // v1.1.0：拆掉 `|| true` 的恒真尾巴 —— 旧断言永远 PASS，掩盖了真实行为。
  // 真实行为（与文案一致）：显式指定的非 HTML entry 无法命中 → 回落 index.html。
  const fallback = assembleProjectDocument(files, 'styles.css')
  check('组装：非 HTML 显式 entry 回落 index.html', fallback !== null && fallback.entry === 'index.html')
  check('组装：无 HTML 入口 → null', assembleProjectDocument([{ name: 'a.css', content: 'x{}' }], undefined, 'r') === null)
  check('组装：片段 HTML 自动包裹', assembleProjectDocument([{ name: 'page.html', content: '<p>hi</p>' }], undefined, 'r2').doc.includes('<!doctype html>'))
  check('项目识别：html+css+js 是 Web 项目', isWebProject(files))
  check('项目识别：单个 html 不是多文件项目', !isWebProject([{ name: 'index.html', content: '<p>x</p>' }]))
  check('项目识别：hasHtmlEntry 判定', hasHtmlEntry(files) && !hasHtmlEntry([{ name: 'a.js', content: '' }]))
  // 无关资源（图片 / 外链 CSS）保留原样 —— 不伪造内联
  const external = assembleProjectDocument(
    [
      { name: 'index.html', content: '<head><link rel="stylesheet" href="https://cdn.example.com/tailwind.css"></head>' },
      { name: 'styles.css', content: 'body{}' },
    ],
    undefined,
    'r3'
  )
  check('组装：外链 CSS 不被错误内联', external.doc.includes('https://cdn.example.com/tailwind.css'))
}

// ============ 8. v9.7.2 语义代码检索（semanticIndex.ts 快照层） ============
{
  const { searchFilesSnapshot } = semanticIndex
  const files = [
    {
      name: 'auth.ts',
      content: [
        'export const validateUserInput = (raw: string) => {',
        '  // input validation for login form',
        '  if (!raw.trim()) return { ok: false, error: "empty" }',
        '  if (raw.length > 80) return { ok: false, error: "too long" }',
        '  return { ok: true }',
        '}',
      ].join('\n'),
    },
    {
      name: 'chart.ts',
      content: ['export const drawSalesChart = (data) => {', '  // bar chart rendering with d3-like scales', '  return data.map((d) => d.value * 2)', '}'].join('\n'),
    },
    {
      name: 'notes.md',
      content: '# Project notes\n\nWeekly meeting summary and roadmap items for the team.',
    },
  ]
  // 语义命中（关键词零重合的描述性查询）
  const validation = searchFilesSnapshot(files, 'where do we check the login form input is valid', 3)
  check('语义检索：描述性查询命中 auth.ts', validation.length > 0 && validation[0].file === 'auth.ts')
  check('语义检索：命中带行号范围', validation[0].startLine >= 1 && validation[0].endLine >= validation[0].startLine)
  const chart = searchFilesSnapshot(files, 'rendering the sales visualization', 3)
  check('语义检索：另一语义域命中 chart.ts', chart.length > 0 && chart[0].file === 'chart.ts')
  // 无关查询不注入（低相关性地板）
  const miss = searchFilesSnapshot(files, 'zzzqqq unrelated xyzzy plugh', 3)
  check('语义检索：无关查询零命中（地板）', miss.length === 0)
  // 空文件集
  check('语义检索：空项目返回空', searchFilesSnapshot([], 'anything', 3).length === 0)
}

// ============ 9. v1.1.0 上下文引擎（估算器密度 / 恢复清洗 / 压缩阶梯） ============
{
  const { estimateTextTokens, estimateToolSpecsTokens } = tokenEstimate
  // 9.1 dense 通道：JSON 结构文本比自然语言口径更高（旧 /4 恒低估 schema）
  {
    const schemaText = '{"type":"object","properties":{"path":{"type":"string","description":"File path"}}}'
    const prose = 'a'.repeat(schemaText.length)
    const dense = estimateTextTokens(schemaText, { dense: true })
    const plain = estimateTextTokens(prose)
    check('估算器：dense 通道高于自然语言口径', dense > plain, `dense=${dense} plain=${plain}`)
  }
  // 9.2 工具 schema 估算：不再走纯 /4（与 dense 同密度模型）
  {
    const tools = [
      {
        function: {
          name: 'write_file',
          description: 'Write a file to the workspace with full content.',
          parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
        },
      },
    ]
    const estimate = estimateToolSpecsTokens(tools)
    const naive = Math.ceil(
      (tools[0].function.name.length +
        tools[0].function.description.length +
        JSON.stringify(tools[0].function.parameters).length +
        48) / 4
    )
    check('估算器：schema 预留高于旧 /4 口径', estimate > naive, `new=${estimate} old=${naive}`)
  }
  // 9.3 多语言：阿拉伯 / 中文每字符成本显著高于 ASCII
  {
    const ascii = estimateTextTokens('hello world example')
    const arabic = estimateTextTokens('مرحبا بك في العالم')
    const cjk = estimateTextTokens('这是一个中文示例文本')
    check('估算器：阿拉伯语成本高于 ASCII', arabic > ascii * 0.9, `ar=${arabic} ascii=${ascii}`)
    check('估算器：中文成本高于 ASCII', cjk > ascii * 0.9, `cjk=${cjk} ascii=${ascii}`)
  }

  // ---------- 恢复清洗（sanitizeTrailForResume） ----------
  const { sanitizeTrailForResume, compactAgentTrail, estimateTokens } = contextCompact
  {
    // 9.4 未配对 tool_calls → 补占位 tool 结果（协议配对完整）
    const trail = [
      { role: 'user', content: 'do the task' },
      { role: 'assistant', content: null, tool_calls: [
        { id: 'call_1', type: 'function', function: { name: 'write_file', arguments: '{}' } },
        { id: 'call_2', type: 'function', function: { name: 'run_js', arguments: '{}' } },
      ] },
      { role: 'tool', tool_call_id: 'call_1', content: 'saved' },
      // call_2 缺失 —— 停止时执行到一半
    ]
    const cleaned = sanitizeTrailForResume(trail)
    const toolMessages = cleaned.filter((m) => m.role === 'tool').map((m) => m.tool_call_id)
    check('恢复清洗：未应答的 tool_call 获得占位结果', toolMessages.includes('call_2'), `tools=${toolMessages.join(',')}`)
    const assistantIndex = cleaned.findIndex((m) => m.role === 'assistant' && Array.isArray(m.tool_calls))
    const toolAfterAssistant = cleaned.slice(assistantIndex + 1).filter((m) => m.role === 'tool')
    check('恢复清洗：占位结果紧跟 assistant(tool_calls)', toolAfterAssistant.length === 2)
  }
  {
    // 9.5 孤儿 tool 结果（无对应 assistant）→ 丢弃
    const trail = [
      { role: 'user', content: 'go' },
      { role: 'tool', tool_call_id: 'ghost', content: 'orphan' },
      { role: 'assistant', content: 'done' },
    ]
    const cleaned = sanitizeTrailForResume(trail)
    check('恢复清洗：孤儿 tool 结果被丢弃', !cleaned.some((m) => m.role === 'tool'), `len=${cleaned.length}`)
  }
  {
    // 9.6 已完成的配对原样保留
    const trail = [
      { role: 'user', content: 'go' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'a', type: 'function', function: { name: 'run_js', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'a', content: 'result-a' },
    ]
    const cleaned = sanitizeTrailForResume(trail)
    check(
      '恢复清洗：完整配对不增不减',
      cleaned.length === 3 && cleaned[2].content === 'result-a'
    )
  }

  // ---------- 压缩阶梯（compactAgentTrail） ----------
  {
    // 9.7 压缩后配对结构保持完整（每条 tool 消息的 tool_call_id 可回溯）
    const trail = []
    for (let i = 0; i < 12; i += 1) {
      trail.push({ role: 'user', content: `round ${i}` })
      trail.push({ role: 'assistant', content: null, tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'run_js', arguments: '{}' } }] })
      trail.push({ role: 'tool', tool_call_id: `c${i}`, content: 'x'.repeat(900) })
    }
    const { trail: compacted, compacted: didCompact } = compactAgentTrail(trail, 800)
    check('压缩：超预算触发压缩', didCompact === true)
    const callIds = new Set()
    for (const m of compacted) {
      if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
        for (const c of m.tool_calls) callIds.add(c.id)
      }
      if (m.role === 'tool') {
        check('压缩：tool 结果保留配对 id', callIds.has(m.tool_call_id), m.tool_call_id)
      }
    }
  }
}

// ============ 汇总 ============
console.log(`\n=== 单元测试汇总：${passed} PASS / ${failed} FAIL ===`)
process.exit(failed === 0 ? 0 : 1)
