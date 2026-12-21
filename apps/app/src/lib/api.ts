import { apiUrl as proxyUrl } from '@/pikku/env.gen'

// Vite strips /api in dev. The embedded Pikku server mounts application routes
// at the origin. Better Auth uses the generated /api/auth base in both modes.
export function apiUrl() {
  return import.meta.env.DEV || import.meta.env.SSR ? proxyUrl() : window.location.origin
}
