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

const tailwindCss = path.resolve(root, 'src/styles/tw.css')
const tailwindLoader = {
  loader: 'postcss-loader',
  options: {
    postcssOptions: { plugins: ['@tailwindcss/postcss'] },
  },
}

type ConfigOptions = {
  apiOrigin?: string
  devServer?: Configuration['devServer']
}

export const createConfig = ({
  apiOrigin = 'https://api.deepseek.com',
  devServer,
}: ConfigOptions = {}): Configuration => ({
  mode: dev ? 'development' : 'production',
  entry: {
    main: './src/main.tsx',
    sw: { import: './src/sw.ts', filename: 'sw.js' },
  },
  output: {
    path: path.resolve(root, 'dist'),
    // v0.7.0 (P1.11) — مسار جذري ثابت: 'auto' يحلّ الأصول نسبياً مقابل مسار
    // المستند، فتتعطل الروابط العميقة (/settings/providers…static/js → 404).
    publicPath: '/',
    filename: 'static/js/[name].[contenthash:8].js',
    chunkFilename: 'static/js/async/[name].[contenthash:8].js',
    cssFilename: 'static/css/[name].[contenthash:8].css',
    cssChunkFilename: 'static/css/async/[name].[contenthash:8].css',
    assetModuleFilename: 'static/media/[name].[contenthash:8][ext]',
    clean: true,
  },
  devtool: dev ? 'cheap-module-source-map' : false,
  lazyCompilation: false,
  resolve: {
    extensions: ['.tsx', '.ts', '.js'],
    extensionAlias: { '.js': ['.ts', '.tsx', '.js'] },
    alias: { '@': path.resolve(root, 'src') },
  },
  module: {
    parser: { 'css/module': { namedExports: false } },
    generator: { 'css/module': { localIdentName: '[local]-[hash:6]' } },
    rules: [
      { test: /\.module\.css$/, type: 'css/module', use: [cssLoader] },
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
    new rspack.HtmlRspackPlugin({
      template: './src/index.html',
      scriptLoading: 'defer',
      chunks: ['main'],
      meta: { 'application-version': version },
    }),
    new rspack.DefinePlugin({
      __API_ORIGIN__: JSON.stringify(apiOrigin),
      // v2.25 — نسخة البناء تُحقن في sw.js لتسمية كاشاته (gemo-shell-<version>)
      // فتنظف activate كاشات النشرات القديمة تلقائياً.
      __APP_VERSION__: JSON.stringify(version),
    }),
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
        {
          from: path.resolve(root, 'src/assets/appicon-512-maskable.png'),
          to: 'appicon-512-maskable.png',
          toType: 'file',
        },
        {
          from: path.resolve(root, 'src/assets/apple-touch-icon.png'),
          to: 'apple-touch-icon.png',
          toType: 'file',
        },
        {
          from: path.resolve(root, 'public/manifest.webmanifest'),
          to: 'manifest.webmanifest',
          toType: 'file',
        },
        {
          from: path.resolve(root, 'public/_headers'),
          to: '_headers',
          toType: 'file',
        },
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
      allowedHosts: process.env.GEMO_DEV_ALLOWED_HOSTS
        ? process.env.GEMO_DEV_ALLOWED_HOSTS.split(',').map((host) => host.trim()).filter(Boolean)
        : undefined,
      // v0.7.0 (P1.11) — مسارات SPA (/chat/:id، /settings/providers…) ترجع
      // index.html محلياً مثلما يفعل الـWorker في الإنتاج، فلا 404 عند التحديث.
      historyApiFallback: true,
      proxy: [
        {
          // v2.9 — محلياً: مسارات /v1 تصل إلى `wrangler dev` (127.0.0.1:8787)
          // فيعمل /v1/firebase-config و/quota والشات في التطوير كما في الإنتاج.
          context: ['/v1'],
          target: 'http://127.0.0.1:8787',
          changeOrigin: true,
        },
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
