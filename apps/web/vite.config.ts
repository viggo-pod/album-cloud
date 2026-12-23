import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const adminEntryCode =
  process.env.VITE_ADMIN_ENTRY_CODE ?? process.env.ADMIN_ENTRY_CODE ?? 'admin';
const buildTarget = process.env.VITE_APP_TARGET === 'admin' ? 'admin' : 'public';

function resolveAppVersion(): string {
  const candidates = [
    path.resolve(__dirname, '../../package.json'),
    path.resolve(__dirname, 'package.json'),
  ];
  for (const pkgPath of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        version?: unknown;
      };
      if (typeof parsed.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim();
      }
    } catch {
      // 忽略不存在或不可读的路径
    }
  }
  return '';
}

const appVersion = resolveAppVersion();

// 开发期按 URL 前缀动态路由至用户态 (/public/index.html) 或商家端 (/admin/index.html)
function dualEntryDevPlugin(): Plugin {
  return {
    name: 'dual-entry-dev',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url ?? '/';
        const pathname = url.split('?')[0] ?? '/';
        if (pathname === `/${adminEntryCode}/manifest.webmanifest` && req.method === 'GET') {
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/manifest+json');
          res.end(
            JSON.stringify({
              id: `/${adminEntryCode}/`,
              name: 'Album Cloud Admin',
              short_name: 'AlbumAdmin',
              description: 'Admin workspace for Album Cloud.',
              start_url: `/${adminEntryCode}/`,
              scope: `/${adminEntryCode}/`,
              display: 'standalone',
              orientation: 'portrait-primary',
              background_color: '#f8fafc',
              theme_color: '#0f172a',
              icons: [
                { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
                { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
                {
                  src: '/icons/icon-maskable-512.png',
                  sizes: '512x512',
                  type: 'image/png',
                  purpose: 'maskable',
                },
              ],
            }),
          );
          return;
        }
        const accept = req.headers.accept ?? '';
        const isPageRequest =
          req.method === 'GET' &&
          accept.includes('text/html') &&
          !pathname.startsWith('/api/') &&
          !pathname.startsWith('/media/') &&
          !pathname.startsWith('/health') &&
          !pathname.startsWith('/@') &&
          !pathname.includes('.');
        if (!isPageRequest) {
          next();
          return;
        }
        const isAdminRoute =
          pathname === `/${adminEntryCode}` ||
          pathname.startsWith(`/${adminEntryCode}/`);
        const htmlFile = path.resolve(
          __dirname,
          isAdminRoute ? 'admin/index.html' : 'public/index.html',
        );
        const rawHtml = fs.readFileSync(htmlFile, 'utf8');
        // 统一让开发模式下的脚本路径以根目录 /public/main.tsx 或 /admin/main.tsx 解析
        const rewritten = rawHtml.replace(
          'src="/main.tsx"',
          `src="/${isAdminRoute ? 'admin' : 'public'}/main.tsx"`,
        );
        const transformed = await server.transformIndexHtml(url, rewritten);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/html');
        res.end(transformed);
      });
    },
  };
}

export default defineConfig(({ command }) => {
  const isBuild = command === 'build';
  const rootDir = isBuild ? path.resolve(__dirname, buildTarget) : __dirname;
  const outDir = path.resolve(__dirname, 'dist', buildTarget);
  const base =
    isBuild && buildTarget === 'admin' ? '/__admin_assets__/' : '/';

  return {
    root: rootDir,
    base,
    publicDir: path.resolve(__dirname, 'static'),
    plugins: [tailwindcss(), react(), ...(isBuild ? [] : [dualEntryDevPlugin()])],
    define: {
      ...(adminEntryCode
        ? {
            'import.meta.env.VITE_ADMIN_ENTRY_CODE': JSON.stringify(adminEntryCode),
          }
        : {}),
      'import.meta.env.VITE_APP_VERSION': JSON.stringify(appVersion),
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, 'src'),
      },
    },
    build: {
      outDir,
      emptyOutDir: true,
      rollupOptions: {
        output: {
          // 构建产物携带内容哈希，避免跨版本部署后浏览器混用旧主包与新分包
          assetFileNames: 'assets/[name]-[hash][extname]',
          chunkFileNames: 'assets/chunk-[name]-[hash].js',
          entryFileNames: 'assets/app-[hash].js',
        },
      },
    },
    server: {
      port: 5173,
      proxy: {
        '/api': {
          target: process.env.VITE_API_PROXY_TARGET ?? 'http://127.0.0.1:3000',
          changeOrigin: true,
        },
        '/health': process.env.VITE_API_PROXY_TARGET ?? 'http://127.0.0.1:3000',
        '/media': process.env.VITE_API_PROXY_TARGET ?? 'http://127.0.0.1:3000',
      },
    },
  };
});
