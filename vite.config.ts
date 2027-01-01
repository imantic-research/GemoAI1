import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';
import {defineConfig} from 'vite';

// v3.5.0 — مسار جذر المشروع بطريقة تعمل على كل إصدارات Node (لا __dirname الذي
// يرفضه المحمّل الأصلي في Vite، ولا projectDir الذي يحتاج Node ≥20.11).
const projectDir = fileURLToPath(new URL('.', import.meta.url));

const buildId = '3.10.0';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        async closeBundle(error?: Error): Promise<void> {
          if (error) {
            return;
          }
          const distDir = path.resolve(projectDir, 'dist');
          const srcAssets = path.resolve(projectDir, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
          const manifestSrc = path.resolve(projectDir, 'public/manifest.webmanifest');
          if (fs.existsSync(distDir) && fs.existsSync(manifestSrc)) {
            fs.copyFileSync(manifestSrc, path.resolve(distDir, 'manifest.webmanifest'));
          }
          // v3.0 — ختم هوية البناء في dist/version.json: الـWorker يقدمها من
          // /version فيقارنها الواجهة مع meta[name=application-version] ويعرض
          // تنبيه التحديث عند توفر نسخة جديدة (نفس آلية versionCheck.ts).
          fs.writeFileSync(path.resolve(distDir, 'version.json'), JSON.stringify({version: buildId}));
          // v3.0 — بناء عامل الخدمة (PWA offline shell + خادم المعاينة) كحزمة
          // واحدة IIFE في dist/sw.js: عامل الخدمة لا يدعم استيرادات ES
          // المتقاطعة، فحزمة مستقلة هي الجذر الصحيح (كانت تُبنى في مسار
          // rspack القديم وضاعت عند التحول إلى vite).
          const esbuild = await import('esbuild');
          await esbuild.build({
            entryPoints: [path.resolve(projectDir, 'src/sw.ts')],
            bundle: true,
            format: 'iife',
            outfile: path.resolve(distDir, 'sw.js'),
            define: {__GEMO_BUILD_ID__: JSON.stringify(buildId)},
            minify: true,
            legalComments: 'none',
            logLevel: 'silent',
          });
        },
      },
    ],
    define: {
      __API_ORIGIN__: JSON.stringify(''),
      __GEMO_BUILD_ID__: JSON.stringify(buildId),
    },
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react', 'zustand', 'clsx'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(projectDir, 'src'),
        cn: path.resolve(projectDir, 'src/lib/utils.ts'),
      },
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
