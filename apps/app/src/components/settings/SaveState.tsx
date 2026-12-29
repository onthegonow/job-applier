import { Button } from '@project/blocks/ui/button'
import { m } from '@/i18n/messages'
import type { Autosave } from '@/lib/autosave'
import { whatFailed } from '@/lib/preview'

/** Says that a form saves by itself, and what to do when it could not. It keeps its place. */
export function SaveState({
  undo,
  retry,
  pending,
  error,
  saved,
  scoring,
}: Autosave & {
  /** Whether anything was saved before. */
  saved: boolean
  /** Whether job scores still follow from what was saved. */
  scoring?: boolean
}) {
  const failed = !!error && !pending
  return (
    <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-2 text-sm">
      <p
        role={failed ? 'alert' : 'status'}
        className={failed ? 'min-w-0 basis-60' : 'text-muted-foreground'}
      >
        {failed
          ? whatFailed(error, m.targets__saveFailed())
          : pending
            ? m.targets__saving()
            : saved
              ? scoring
                ? m.targets__scoring()
                : m.targets__saved()
              : m.targets__savesItself()}
      </p>
      {failed && (
        <Button type="button" size="sm" variant="outline" onClick={retry}>
          {m.targets__retry()}
        </Button>
      )}
      {/* Never disabled, only marked so: it would lose the focus once it is used. */}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-disabled={!undo}
        onClick={() => undo?.run()}
      >
        {m.targets__undo()}
      </Button>
    </div>
  )
}
