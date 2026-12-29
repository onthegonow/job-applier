import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRouter, useRouterState } from '@tanstack/react-router'
import { RefreshCw } from 'lucide-react'
import { useContext } from 'react'
import { Button } from '@project/blocks/ui/button'
import { m } from '@/i18n/messages'
import { desktop, PendingSaveContext } from '@/lib/desktop'
import { assistantKey, type Setup } from '@/lib/provider'

/** Reads the open page again, and opens one that failed. It also tests the assistant, in Settings or when it has a problem. */
export function RefreshButton({ onRefresh }: { onRefresh: () => void }) {
  const client = useQueryClient()
  const router = useRouter()
  const unsaved = useContext(PendingSaveContext)
  const settings = useRouterState({ select: (s) => s.location.pathname === '/app/settings' })
  const refresh = useMutation({
    mutationFn: async () => {
      onRefresh()
      // A page that failed on what it had read must not get the same again.
      client.removeQueries({ type: 'inactive' })
      const page = Promise.all([client.invalidateQueries(), router.invalidate()])
      const setup = client.getQueryData<Setup>(assistantKey)
      const installed = setup?.assistants.filter((each) => each.installed) ?? []
      const used = installed.filter(({ id }) => !setup?.chosen || id === setup.chosen)
      for (const { id, state } of used)
        if (state !== 'checking' && (settings || state === 'problem'))
          await desktop.post('/assistant/setup', { check: id })
      await page
      if (used.length) await client.invalidateQueries({ queryKey: assistantKey })
    },
  })
  const label = unsaved
    ? m.nav__refreshUnsaved()
    : refresh.isError
      ? m.nav__refreshFailed()
      : m.nav__refresh()
  return (
    <Button
      variant={refresh.isError ? 'destructive' : 'ghost'}
      size="icon-sm"
      title={label}
      aria-label={label}
      aria-busy={refresh.isPending}
      aria-disabled={unsaved || refresh.isPending}
      onClick={() => {
        if (!unsaved && !refresh.isPending) refresh.mutate()
      }}
    >
      <RefreshCw
        aria-hidden
        className={refresh.isPending ? 'size-4 motion-safe:animate-spin' : 'size-4'}
      />
    </Button>
  )
}
