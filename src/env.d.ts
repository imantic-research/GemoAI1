declare module '*.module.css' {
  const classes: Record<string, string>
  export default classes
}

declare module '*.css' {}

declare module '*.png' {
  const url: string
  export default url
}

declare module '*.jpg' {
  const url: string
  export default url
}

declare module '*.webp' {
  const url: string
  export default url
}

declare module '*.woff2' {
  const url: string
  export default url
}

declare module '*.svg' {
  const url: string
  export default url
}

declare const __API_ORIGIN__: string
/** Build identity shared by the SPA bundle and the service worker. */
declare const __GEMO_BUILD_ID__: string

declare module 'prismjs/components/*' {}

declare module 'katex/contrib/mhchem' {}
