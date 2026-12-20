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

declare module '*.svg' {
  const url: string
  export default url
}

declare const __API_ORIGIN__: string

/** نسخة البناء من package.json — تُحقن عبر DefinePlugin وتُسمي كاشات الـPWA (sw.ts). */
declare const __APP_VERSION__: string


declare module 'prismjs/components/*' {}

declare module 'katex/contrib/mhchem' {}
