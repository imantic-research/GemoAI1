let composerElement: HTMLElement | null = null

export const registerComposer = (element: HTMLElement | null): void => {
  composerElement = element
}

export const getComposerRect = (): DOMRect | null => {
  if (!composerElement || !composerElement.isConnected) {
    return null
  }
  return composerElement.getBoundingClientRect()
}
