import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from '@rspack/cli'
import { rspack, type Configuration } from '@rspack/core'

const dev = process.env.NODE_ENV !== 'production'
const targets = ['chrome >= 105', 'edge >= 105', 'safari >= 16', 'firefox >= 110']
const root = path.dirname(fileURLToPath(import.meta.url))
const { version } = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8')
) as { version: string }

const cssLoader = {
  loader: 'builtin:lightningcss-loader',
  options: { targets },
}

/** v1.2.0 AI Elements（shadcn/ui base）：Tailwind CSS v4 只服务 shadcn 组件样式
 *  （src/styles/tw.css 入口，@tailwindcss/postcss 先编译，再交 lightningcss 压缩），
 *  其余样式仍走原生 CSS Modules 管线 —— 两条管线零冲突。 */
const tailwindCss = path.resolve(root, 'src/styles/tw.css')
const tailwindLoader = {
  loader: 'postcss-loader',
  options: {
    postcssOptions: { plugins: ['@tailwindcss/postcss'] },
  },
}

type ConfigOptions = {
  /** 公开 API 的地址，注入为 __API_ORIGIN__ */
  apiOrigin?: string
  /** 开发服务器配置，支持本地接口代理 */
  devServer?: Configuration['devServer']
}

/** 创建构建配置，支持自定义 API 地址和开发服务器选项 */
export const createConfig = ({
  apiOrigin = 'https://api.deepseek.com',
  devServer,
}: ConfigOptions = {}): Configuration => ({
  mode: dev ? 'development' : 'production',
  // v1.23.0: مدخلان — التطبيق + خادم المعاينة (Service Worker يُبني جذريًا sw.js)
  entry: {
    main: './src/main.tsx',
    sw: { import: './src/sw.ts', filename: 'sw.js' },
  },
  output: {
    path: path.resolve(root, 'dist'),
    // 运行时按当前脚本地址推导资源路径，file:// 下异步 chunk、字体都按相对位置加载
    publicPath: 'auto',
    filename: 'static/js/[name].[contenthash:8].js',
    chunkFilename: 'static/js/async/[name].[contenthash:8].js',
    cssFilename: 'static/css/[name].[contenthash:8].css',
    cssChunkFilename: 'static/css/async/[name].[contenthash:8].css',
    assetModuleFilename: 'static/media/[name].[contenthash:8][ext]',
    clean: true,
  },
  devtool: dev ? 'cheap-module-source-map' : false,
  // 开发模式预编译异步模块，保持首次加载代码高亮和公式时的页面状态
  lazyCompilation: false,
  resolve: {
    extensions: ['.tsx', '.ts', '.js'],
    // 将 .js 导入路径解析到同名 .ts、.tsx 或 .js 文件
    extensionAlias: { '.js': ['.ts', '.tsx', '.js'] },
    // v1.2.0：shadcn/ui AI Elements 组件使用 "@/components/ui/*" 导入路径
    alias: { '@': path.resolve(root, 'src') },
  },
  module: {
    // CSS Modules 使用默认导出：`import styles from './x.module.css'`
    parser: { 'css/module': { namedExports: false } },
    generator: { 'css/module': { localIdentName: '[local]-[hash:6]' } },
    rules: [
      { test: /\.module\.css$/, type: 'css/module', use: [cssLoader] },
      // v1.2.0：普通 CSS 走 lightningcss；Tailwind 入口（tw.css）先经
      // @tailwindcss/postcss 编译（use 数组后者先执行），再交 lightningcss 压缩
      {
        test: /\.css$/,
        exclude: /\.module\.css$/,
        type: 'css',
        oneOf: [
          { include: tailwindCss, use: [cssLoader, tailwindLoader] },
          { use: [cssLoader] },
        ],
      },
      {
        test: /\.(j|t)sx?$/,
        exclude: /[\\/]node_modules[\\/]/,
        loader: 'builtin:swc-loader',
        options: {
          jsc: {
            parser: { syntax: 'typescript', tsx: true },
            transform: { react: { runtime: 'automatic', development: dev } },
            externalHelpers: true,
          },
          env: { targets },
        },
        type: 'javascript/auto',
      },
      { test: /\.(woff2?|ttf)$/, type: 'asset/resource' },
      { test: /\.(png|jpe?g|gif|svg|webp)$/i, type: 'asset/resource' },
    ],
  },
  plugins: [
    // 经典 defer 脚本支持 file:// 页面的资源加载（chunks: main فقط — sw.js
    // خادم المعاينة يُسجَّل برمجيًا ولا يُحقن في HTML）
    new rspack.HtmlRspackPlugin({
      template: './src/index.html',
      scriptLoading: 'defer',
      chunks: ['main'],
      meta: { 'application-version': version },
    }),
    new rspack.DefinePlugin({ __API_ORIGIN__: JSON.stringify(apiOrigin) }),
    new rspack.CopyRspackPlugin({
      patterns: [
        { from: path.resolve(root, 'LICENSE'), to: 'LICENSE', toType: 'file' },
        {
          from: path.resolve(root, 'src/assets/appicon-32.png'),
          to: 'favicon.png',
          toType: 'file',
        },
        {
          from: path.resolve(root, 'src/assets/appicon-192.png'),
          to: 'appicon-192.png',
          toType: 'file',
        },
        {
          from: path.resolve(root, 'src/assets/appicon-512.png'),
          to: 'appicon-512.png',
          toType: 'file',
        },
        // v1.51.0: PWA manifest — the 192/512 icons used to be copied with no
        // manifest referencing them, so install/splash never worked (item 19).
        {
          from: path.resolve(root, 'public/manifest.webmanifest'),
          to: 'manifest.webmanifest',
          toType: 'file',
        },
        // v1.51.0: Workers Static Assets reads `_headers` from the assets root —
        // this is where the SPA gets its CSP and hardening headers (item 40).
        {
          from: path.resolve(root, 'public/_headers'),
          to: '_headers',
          toType: 'file',
        },
        // v9.7.1 3D Viewer 解码器（Draco 网格压缩 + KTX2/Basis 纹理转码）：
        // three.js 的 DRACOLoader / KTX2Loader 按固定文件名从这些目录按需加载 wasm。
        {
          from: path.resolve(root, 'node_modules/three/examples/jsm/libs/draco'),
          to: 'static/three/draco',
          toType: 'dir',
        },
        {
          from: path.resolve(root, 'node_modules/three/examples/jsm/libs/basis'),
          to: 'static/three/basis',
          toType: 'dir',
        },
      ],
    }),
  ],
  optimization: {
    // v1.51.0 (items 50): keep the async graph from exploding into 100+ tiny
    // chunks. Groups only ASYNC chunks — the initial `main` entry stays whole so
    // HtmlRspackPlugin's `chunks: ['main']` keeps injecting it (an initial vendor
    // split would silently drop React from the HTML).
    splitChunks: {
      chunks: 'async',
      minSize: 40_000,
      minChunks: 1,
      maxAsyncRequests: 40,
      cacheGroups: {
        three: { test: /[\\/]node_modules[\\/]three[\\/]/, name: 'three', priority: 30 },
        mermaid: { test: /[\\/]node_modules[\\/]mermaid[\\/]/, name: 'mermaid', priority: 30 },
        katex: { test: /[\\/]node_modules[\\/]katex[\\/]/, name: 'katex', priority: 30 },
        vendor: {
          test: /[\\/]node_modules[\\/]/,
          name: 'vendor',
          priority: 10,
          reuseExistingChunk: true,
        },
      },
    },
  },
  performance: { hints: false },
  devServer: { port: 8090, ...devServer },
})

// eslint-disable-next-line import/no-default-export
export default defineConfig(
  createConfig({
    devServer: {
      // 云预览：托管域名是动态的（每次工作区重建都会变），所以不写死任何主机名 ——
      // 由环境变量注入允许列表（逗号分隔），本地开发不设置时行为与之前完全一致。
      allowedHosts: process.env.GEMO_DEV_ALLOWED_HOSTS
        ? process.env.GEMO_DEV_ALLOWED_HOSTS.split(',').map((host) => host.trim()).filter(Boolean)
        : undefined,
      // 官方发现服务的 /models 预检（OPTIONS）返回 405，浏览器直连受限；
      // 开发模式下经同源代理转发，生产静态部署由内置模型快照兜底。
      proxy: [
        {
          context: ['/intern-ai-proxy'],
          target: 'https://discovery-api.intern-ai.org.cn',
          changeOrigin: true,
          secure: true,
          pathRewrite: { '^/intern-ai-proxy': '' },
        },
      ],
    },
  })
)
