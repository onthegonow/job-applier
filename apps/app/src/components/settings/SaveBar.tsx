import type { ReactNode } from 'react'
import type { I18nString } from '@pikku/react'
import { Button } from '@project/blocks/ui/button'
import { m } from '@/i18n/messages'

/** What is not saved yet, with the way to save it or take it back. It keeps its place. */
export function SaveBar({
  dirty,
  saved,
  unconfirmed,
  pending,
  children,
  onSave,
  onUndo,
}: {
  dirty: boolean
  /** Whether anything was saved before. */
  saved: boolean
  /** Why what is shown should be saved although nothing was changed. */
  unconfirmed?: I18nString
  pending: boolean
  /** What is unsaved, in words. */
  children?: ReactNode
  onSave: () => void
  onUndo: () => void
}) {
  const able = dirty && !pending
  const savable = (dirty || !!unconfirmed) && !pending
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-3">
      <div role="status" className="min-w-0 flex-1 basis-48 text-sm wrap-anywhere">
        {dirty ? (
          <>
            <p className="font-medium">{m.targets__unsaved()}</p>
            {children}
          </>
        ) : (
          <span className="text-muted-foreground">
            {unconfirmed ?? (saved ? m.targets__allSaved() : m.targets__nothingSaved())}
          </span>
        )}
      </div>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-disabled={!able}
        onClick={() => able && onUndo()}
      >
        {m.targets__undo()}
      </Button>
      <Button type="button" size="sm" aria-disabled={!savable} onClick={() => savable && onSave()}>
        {pending
          ? m.targets__saving()
          : unconfirmed && !dirty
            ? m.targets__confirm()
            : m.targets__save()}
      </Button>
    </div>
  )
}
