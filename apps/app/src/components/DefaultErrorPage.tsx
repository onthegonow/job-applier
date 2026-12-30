import { useEffect } from 'react'
import { Disclosure } from '@/components/Disclosure'
import type { ErrorComponentProps } from '@tanstack/react-router'
import { Button } from '@project/blocks/ui/button'
import { m } from '@/i18n/messages'

// While developing, a hot update can leave old and new code on one page. Only loading it again helps.
// The count starts over then, so a page that fails by itself does not load again and again.
let updates = 0
import.meta.hot?.on('vite:afterUpdate', () => {
  updates++
})

export function DefaultErrorPage({ error }: ErrorComponentProps) {
  useEffect(() => {
    if (!import.meta.hot) return
    const load = () => window.location.reload()
    if (updates) return load()
    import.meta.hot.on('vite:afterUpdate', load)
    return () => import.meta.hot?.off('vite:afterUpdate', load)
  }, [])
  return (
    <main className="mx-auto flex min-h-svh max-w-md flex-col justify-center gap-4 p-6">
      <h1 className="text-2xl font-semibold">{m.error__title()}</h1>
      <p className="text-muted-foreground">{m.error__hint()}</p>
      <div>
        <Button onClick={() => window.location.reload()}>{m.error__retry()}</Button>
      </div>
      <Disclosure label={m.error__details()}>
        <pre className="mt-2 overflow-auto rounded-md bg-muted p-3 text-xs whitespace-pre-wrap">
          {error instanceof Error ? error.message : String(error)}
        </pre>
      </Disclosure>
    </main>
  )
}
