type Mermaid = typeof import('mermaid').default

let mermaidPromise: Promise<Mermaid> | null = null
let renderQueue = Promise.resolve()
let nextId = 0
let configuredTheme: 'dark' | 'default' | null = null

const loadMermaid = () => {
  mermaidPromise ??= import('mermaid')
    .then((module) => module.default)
    .catch((error: unknown) => {
      mermaidPromise = null
      configuredTheme = null
      throw error
    })
  return mermaidPromise
}

const sanitizeMermaid = (code: string) => code.replace(/<((?:img|image)\s+)/gi, '&lt;$1')

/* v2.18 — one calm palette per theme (Mistral Vibe canvas): slate nodes with
 * soft borders on the elevated card, readable edge labels that sit on the
 * card surface instead of the white default, so diagrams never flash a white
 * label box over a dark card. */
const THEME_VARIABLES = {
  dark: {
    darkMode: true,
    background: '#1b1b1c',
    primaryColor: '#2a2c31',
    primaryTextColor: '#e9ebef',
    primaryBorderColor: '#454954',
    secondaryColor: '#24262b',
    secondaryTextColor: '#dfe2e8',
    secondaryBorderColor: '#3c4049',
    tertiaryColor: '#1f2125',
    tertiaryTextColor: '#c9ccd3',
    tertiaryBorderColor: '#363a42',
    lineColor: '#8a909c',
    textColor: '#e9ebef',
    clusterBkg: '#202226',
    clusterBorder: '#3a3e47',
    edgeLabelBackground: '#1b1b1c',
    noteBkgColor: '#2a2c31',
    noteBorderColor: '#454954',
    noteTextColor: '#e9ebef',
    actorBkg: '#2a2c31',
    actorBorder: '#454954',
    actorTextColor: '#e9ebef',
    actorLineColor: '#8a909c',
    signalColor: '#dfe2e8',
    signalTextColor: '#e9ebef',
    labelBoxBkgColor: '#2a2c31',
    labelBoxBorderColor: '#454954',
    labelTextColor: '#e9ebef',
    loopTextColor: '#e9ebef',
    fontSize: '14px',
  },
  default: {
    darkMode: false,
    background: '#ffffff',
    primaryColor: '#f1f3f7',
    primaryTextColor: '#1f2430',
    primaryBorderColor: '#cfd4de',
    secondaryColor: '#f6f8fb',
    secondaryTextColor: '#1f2430',
    secondaryBorderColor: '#d6dae3',
    tertiaryColor: '#fafbfc',
    tertiaryTextColor: '#333a47',
    tertiaryBorderColor: '#dfe3ea',
    lineColor: '#7a8190',
    textColor: '#1f2430',
    clusterBkg: '#f7f8fa',
    clusterBorder: '#d6dae3',
    edgeLabelBackground: '#ffffff',
    noteBkgColor: '#f1f3f7',
    noteBorderColor: '#cfd4de',
    noteTextColor: '#1f2430',
    fontSize: '14px',
  },
} as const

export const renderMermaid = (
  code: string,
  dark: boolean,
  isCancelled: () => boolean
): Promise<string | null> => {
  const result = renderQueue.then(async () => {
    if (isCancelled() || !code.trim()) {
      return null
    }

    const mermaid = await loadMermaid()
    if (isCancelled()) {
      return null
    }

    const theme = dark ? 'dark' : 'default'
    if (configuredTheme !== theme) {
      mermaid.initialize({
        theme,
        securityLevel: 'strict',
        startOnLoad: false,
        suppressErrorRendering: true,
        fontFamily: 'inherit',
        themeVariables: THEME_VARIABLES[theme],
        flowchart: { curve: 'basis', useMaxWidth: true, padding: 14, nodeSpacing: 36, rankSpacing: 44 },
        sequence: { useMaxWidth: true },
        gantt: { useMaxWidth: true },
      })
      configuredTheme = theme
    }

    const { svg } = await mermaid.render(`standalone-mermaid-${nextId++}`, sanitizeMermaid(code))
    return isCancelled() ? null : svg
  })

  renderQueue = result.then(
    () => {},
    () => {}
  )
  return result
}
