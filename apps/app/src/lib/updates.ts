import { invoke } from '@tauri-apps/api/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { desktop } from './desktop'

// The Mac app finds, downloads and installs updates itself (`src-tauri/src/update.rs`), so the
// same calls work on the app's own pages and on the page shown without a server.
type Off = 'preview' | 'no-key' | 'not-an-app' | 'move-to-applications'
type Problem =
  | 'offline'
  | 'signature'
  | 'download'
  | 'busy'
  | 'stop'
  | 'port'
  | 'disk'
  | 'install'
  | 'reinstall'
  | 'wrong-server'
type Phase =
  | { phase: 'idle' | 'checking' | 'stopping' | 'installing' }
  | { phase: 'waiting'; working: number; unsaved: boolean }
  | { phase: 'downloading'; percent: number | null }

export type AppUpdate = Phase & {
  system: string
  installed: string
  off: Off | null
  latest: string | null
  /** The latest version is downloaded and checked, and waits for the person. */
  ready: boolean
  notes: string | null
  problem: Problem | null
  checkedMs: number | null
  page: 'starting' | 'ready' | 'failed' | 'updating'
  message: { code: string; text: string } | null
}
type Ask = ['update_check' | 'update_install' | 'update_by_hand' | 'server_retry']

export const inMacApp = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

let reported = false
// `dev:live` waits with what would load this page again. See `followDeploys` in vite.config.ts.
const tellDevServer = () => import.meta.hot?.send('job-applier:unsaved', reported)
import.meta.hot?.on('vite:ws:connect', tellDevServer)

export function reportUnsaved(unsaved: boolean) {
  reported = unsaved
  tellDevServer()
  if (inMacApp()) void invoke('update_unsaved', { unsaved }).catch(() => {})
}

const key = ['mac-app-update']

export function useAppUpdate() {
  const client = useQueryClient()
  const { data } = useQuery({
    queryKey: key,
    queryFn: () => invoke<AppUpdate>('update_state'),
    enabled: inMacApp(),
    networkMode: 'always',
    retry: false,
    // Quick while something is happening, so each step of an update shows.
    refetchInterval: ({ state }) =>
      state.data && state.data.phase === 'idle' && state.data.page === 'ready' ? 15_000 : 1000,
  })
  const { mutate: ask } = useMutation({
    mutationFn: ([command]: Ask) => invoke<AppUpdate | null>(command),
    networkMode: 'always',
    onSuccess: (state) => (state ? client.setQueryData(key, state) : undefined),
  })
  return { update: data, ask }
}

const day = 86_400_000
const deferred = 'job-applier:defer-update'
const deferralKey = ['defer-update']

/** What was put off on this page. It counts even where local storage is turned off. */
let kept = ''

/** The version the person put off, and until when. After that it counts no longer. */
function readDeferral() {
  try {
    kept = localStorage.getItem(deferred) ?? kept
  } catch {
    // Then only this page knows.
  }
  return Number(kept.split(':')[1]) > Date.now() ? kept : ''
}

/** The version in use, the newest one, and whether to say so. The header and Settings share it. */
export function useUpdates() {
  const client = useQueryClient()
  // A browser tab cannot ask the Mac app, so it shows what the app told the server.
  const heard = useQuery({
    queryKey: ['app-updates'],
    queryFn: () => desktop.post('/editor/updates', {}),
    networkMode: 'always',
    refetchInterval: 60_000,
    retry: false,
  }).data
  const { update, ask } = useAppUpdate()
  const later = useQuery({
    queryKey: deferralKey,
    queryFn: readDeferral,
    networkMode: 'always',
    initialData: readDeferral,
    staleTime: Infinity,
    // So that it ends on a page that stays open.
    refetchInterval: 60_000,
  }).data
  const [hidden] = later.split(':')
  const installed = update?.installed ?? heard?.installed
  const latest = update ? update.latest : heard?.latest
  // In the app the notice waits until the download is ready to install.
  const available = update ? update.ready : heard?.available
  return {
    update,
    ask,
    installed,
    latest,
    available,
    show: available && latest !== hidden,
    defer() {
      kept = `${latest}:${Date.now() + day}`
      client.setQueryData(deferralKey, kept)
      try {
        localStorage.setItem(deferred, kept)
      } catch {
        // Then it lasts as long as this page.
      }
    },
  }
}
