import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { paraglideVitePlugin } from '@inlang/paraglide-js'
import { fileURLToPath, URL } from 'node:url'

const path = (from: string) => fileURLToPath(new URL(from, import.meta.url))

// The page inside the Mac app for when there is no server. It is a plain page of the
// same components: `vite.config.ts` builds the app that the server itself serves.
export default defineConfig({
  root: path('./recovery'),
  base: './',
  publicDir: false,
  plugins: [
    paraglideVitePlugin({
      project: path('./project.inlang'),
      outdir: path('./src/paraglide'),
    }),
    tailwindcss(),
    react(),
  ],
  resolve: { alias: { '@': path('./src') } },
  build: { outDir: path('./src-tauri/recovery'), emptyOutDir: true },
})
