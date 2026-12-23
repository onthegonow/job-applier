import { PikkuFetch } from '@sdk/api/pikku-fetch.gen'
import { apiUrl } from '@/lib/api'
import { createContext, useContext, useLayoutEffect } from 'react'

export const desktop = new PikkuFetch()
desktop.setServerUrl(apiUrl())

export const PendingSaveContext = createContext(false)
export const PendingEditsContext = createContext<(() => () => void) | null>(null)
export function usePendingEdit(dirty: boolean) {
  const register = useContext(PendingEditsContext)
  useLayoutEffect(() => {
    if (dirty) return register?.()
  }, [dirty, register])
}
