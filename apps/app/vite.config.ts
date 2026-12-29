import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import { paraglideVitePlugin } from '@inlang/paraglide-js'
import { fileURLToPath, URL } from 'node:url'
import { pikkuVite } from '@pikku/vite'

const base = process.env.PIKKUSTUDIO_FRONTEND_BASE || '/'

// Set for a second server beside the usual one on this checkout (scripts/dev-data.ts). It keeps
// its own prepared packages and leaves compiling the translations to the first.
const second = !!process.env.VITE_SECOND_SERVER

/**
 * Pikku writes its client again each time it generates, for a migration too, and mostly only the
 * paths of types differ. Then nothing that runs has changed, so the page must not reload.
 */
function keepPageWhenGenerating(): Plugin {
  const served = new Map<string, string>()
  const running = (code: string) => code.replace(/^import type .*$/gm, '')
  return {
    name: 'keep-page-when-generating',
    apply: 'serve',
    enforce: 'pre',
    transform(code, id) {
      if (/\.gen\.ts$/.test(id)) served.set(id, running(code))
    },
    async hotUpdate({ file, read }) {
      const before = served.get(file)
      if (before !== undefined && before === running(await read())) return []
    },
  }
}

/**
 * For `dev:live`, which runs this server with a channel to it (scripts/dev-data.ts). While a deploy
 * changes functions, open pages keep the code that fits the answers they have. Once the new API
 * answers they load again, and one with unsaved changes does when those are saved.
 */
function followDeploys(): Plugin {
  type Page = { send: (payload: { type: 'full-reload' }) => void }
  const unsaved = new Set<Page>()
  const waiting = new Set<Page>()
  let restarting = false
  return {
    name: 'follow-deploys',
    apply: 'serve',
    enforce: 'pre',
    configureServer(server) {
      if (!process.send) return
      const say = () => process.send?.({ unsaved: unsaved.size > 0 })
      const load = (page: Page) => {
        waiting.delete(page)
        page.send({ type: 'full-reload' })
      }
      server.ws.on('job-applier:unsaved', (is: boolean, page: Page) => {
        if (is) unsaved.add(page)
        else unsaved.delete(page)
        say()
        if (!is && waiting.has(page)) load(page)
      })
      server.ws.on('vite:client:disconnect', (_: undefined, page: Page) => {
        unsaved.delete(page)
        waiting.delete(page)
        say()
      })
      const told = ({ pages }: { pages?: 'hold' | 'done' }) => {
        if (pages === 'hold') restarting = true
        if (pages !== 'done' || !(restarting || waiting.size)) return
        restarting = false
        for (const page of server.ws.clients) {
          if (unsaved.has(page)) waiting.add(page)
          else load(page)
        }
      }
      process.on('message', told)
      server.httpServer?.once('close', () => process.off('message', told))
      say()
    },
    hotUpdate() {
      if ((restarting || waiting.size) && this.environment.name === 'client') return []
    },
  }
}

export default defineConfig({
  base,
  cacheDir: second ? 'node_modules/.vite-second' : 'node_modules/.vite',
  plugins: [
    keepPageWhenGenerating(),
    followDeploys(),
    // Compile messages/*.json → src/paraglide so `m` resolves, with HMR
    // on message edits. Must run first.
    !second && paraglideVitePlugin({ project: './project.inlang', outdir: './src/paraglide' }),
    tailwindcss(),
    // Pikku serves index.html for client routes in the standalone executable.
    tanstackStart({ spa: { enabled: true, prerender: { outputPath: '/index.html' } } }),
    // Reads pikku.config.json: the data-testid stamping browser scenarios address
    // controls by, and (dev only) the cross-site session relay Better Auth needs
    // in the console's preview iframe.
    pikkuVite(),
    react(),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // The generated client for the api backend (written by `pikku all`).
      '@sdk/api': fileURLToPath(new URL('../../.pikku/sdk/api/exposed', import.meta.url)),
    },
  },
  server: {
    host: '127.0.0.1',
    strictPort: true,
    allowedHosts: ['localhost', '127.0.0.1'],
    fs: {
      deny: [
        '**/.env*',
        '**/.git/**',
        '**/local/**',
        '**/outputs/**',
        '**/.pikku-runtime/**',
        '**/*.sqlite*',
        '**/*.db*',
        '**/*.{crt,pem}',
      ],
    },
    // Local dev only — mirrors the sandbox edge (Caddy): /api/auth/* keeps its
    // prefix (Better Auth mounts there), every other /api/* reaches the pikku
    // dev server unprefixed (/rpc/...). In the sandbox Caddy handles /api
    // before Vite, so this proxy never fires there.
    // changeOrigin stays false so the backend sees Host = the app origin —
    // Better Auth trusts the request origin only when it matches Host.
    proxy: {
      '/api/auth': {
        target: process.env.VITE_API_PROXY ?? 'http://localhost:3000',
        changeOrigin: false,
      },
      '/api': {
        target: process.env.VITE_API_PROXY ?? 'http://localhost:3000',
        changeOrigin: false,
        // Sends x-forwarded-proto/host so the backend's analytics origin check
        // sees http://localhost, not the https it assumes without the header.
        xfwd: true,
        rewrite: (path) => path.replace(/^\/api/, ''),
        // Forward the WebSocket upgrade too, so a pikku channel over /api works
        // the day someone adds one. Nothing here opens a socket yet; without
        // this the handshake would stop at Vite and fail in local dev only,
        // since Caddy already carries upgrades in the sandbox.
        ws: true,
      },
      // File content: the pikku dev server serves uploads (PUT) and assets (GET)
      // AT these prefixes (pikku.config.json content.uploadUrlPrefix/assetUrlPrefix),
      // so proxy them through WITHOUT a rewrite. `/content` (not `/assets`) avoids
      // colliding with Vite/TanStack's own built asset paths. In the sandbox Caddy
      // handles these before Vite, so this proxy only fires in local dev.
      '/upload': {
        target: process.env.VITE_API_PROXY ?? 'http://localhost:3000',
        changeOrigin: false,
      },
      '/content': {
        target: process.env.VITE_API_PROXY ?? 'http://localhost:3000',
        changeOrigin: false,
      },
    },
  },
})
