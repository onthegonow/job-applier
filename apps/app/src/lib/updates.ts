import { invoke } from '@tauri-apps/api/core'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

// The Mac app finds, downloads and installs updates itself (`src-tauri/src/update.rs`), so the
// same calls work on the app's own pages and on the page shown without a server.
type Off = 'preview' | 'no-key' | 'not-an-app' | 'move-to-applications'
type Problem =
  | 'offline'
  | 'invite-missing'
  | 'invite-refused'
  | 'invite-not-saved'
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
type Ask =
  | ['update_check' | 'update_install' | 'update_by_hand' | 'server_retry']
  | ['update_invite', { code: string }]

export const inMacApp = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

export function reportUnsaved(unsaved: boolean) {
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
    mutationFn: ([command, args]: Ask) => invoke<AppUpdate | null>(command, args),
    networkMode: 'always',
    onSuccess: (state) => (state ? client.setQueryData(key, state) : undefined),
  })
  return { update: data, ask }
}
