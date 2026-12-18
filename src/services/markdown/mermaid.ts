type Mermaid = typeof import('mermaid').default

let mermaidPromise: Promise<Mermaid> | null = null
let renderQueue = Promise.resolve()
let nextId = 0

const loadMermaid = () => {
  mermaidPromise ??= import('mermaid')
    .then((module) => module.default)
    .catch((error: unknown) => {
      mermaidPromise = null
      throw error
    })
  return mermaidPromise
}

const sanitizeMermaid = (code: string) => code.replace(/<((?:img|image)\s+)/gi, '&lt;$1')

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

    mermaid.initialize({
      theme: dark ? 'dark' : 'default',
      securityLevel: 'strict',
      startOnLoad: false,
      suppressErrorRendering: true,
      fontFamily: 'inherit',
      themeVariables: dark
        ? {
            darkMode: true,
            background: '#17181d',
            primaryColor: '#2a2d36',
            primaryTextColor: '#e8eaef',
            primaryBorderColor: '#4a4f5c',
            secondaryColor: '#23262e',
            tertiaryColor: '#1c1e24',
            lineColor: '#8b91a0',
            textColor: '#e8eaef',
            fontSize: '14px',
          }
        : {
            darkMode: false,
            background: '#ffffff',
            primaryColor: '#eef1f7',
            primaryTextColor: '#1f2430',
            primaryBorderColor: '#cfd4de',
            secondaryColor: '#f4f6fa',
            tertiaryColor: '#f8f9fc',
            lineColor: '#7a8190',
            textColor: '#1f2430',
            fontSize: '14px',
          },
      flowchart: { curve: 'basis', htmlLabels: true, useMaxWidth: true, padding: 14 },
      sequence: { useMaxWidth: true },
      gantt: { useMaxWidth: true },
    })

    const { svg } = await mermaid.render(`standalone-mermaid-${nextId++}`, sanitizeMermaid(code))
    return isCancelled() ? null : svg
  })

  renderQueue = result.then(
    () => {},
    () => {}
  )
  return result
}
