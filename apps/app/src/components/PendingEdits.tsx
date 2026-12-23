import { useCallback, useRef, useState, type ReactNode } from 'react'
import { useBlocker } from '@tanstack/react-router'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogFooter,
} from '@project/blocks/ui/alert-dialog'
import { m } from '@/i18n/messages'
import { PendingEditsContext, PendingSaveContext } from '@/lib/desktop'

// One prompt even if the current letter, outline and form each have pending work.
export function PendingEdits({ children }: { children: ReactNode }) {
  const count = useRef(0)
  const [dirty, setDirty] = useState(false)
  const register = useCallback(() => {
    count.current++
    setDirty(true)
    return () => {
      count.current--
      setDirty(count.current > 0)
    }
  }, [])
  const blocker = useBlocker({
    shouldBlockFn: () => count.current > 0,
    enableBeforeUnload: dirty,
    withResolver: true,
  })
  return (
    <PendingEditsContext.Provider value={register}>
      <PendingSaveContext.Provider value={dirty}>{children}</PendingSaveContext.Provider>
      <AlertDialog open={blocker.status === 'blocked'}>
        <AlertDialogContent onEscapeKeyDown={() => blocker.reset?.()}>
          <AlertDialogHeader>
            <AlertDialogTitle>{m.job__stay()}</AlertDialogTitle>
            <AlertDialogDescription>{m.job__unsavedDescription()}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => blocker.reset?.()}>
              {m.job__keepEditing()}
            </AlertDialogCancel>
            <AlertDialogAction onClick={() => blocker.proceed?.()}>
              {m.job__leave()}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </PendingEditsContext.Provider>
  )
}
