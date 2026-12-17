import { PikkuFetch } from '@sdk/api/pikku-fetch.gen'
import { apiUrl } from '@/pikku/env.gen'
import { useBlocker } from '@tanstack/react-router'
import { m } from '@/i18n/messages'

export const desktop = new PikkuFetch()
desktop.setServerUrl(apiUrl())

export function usePendingEdit(dirty: boolean) {
  useBlocker({
    shouldBlockFn: () => dirty && !window.confirm(m.job__stay()),
    enableBeforeUnload: dirty,
  })
}
