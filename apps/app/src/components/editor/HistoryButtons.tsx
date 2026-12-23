import { Undo2, Redo2 } from 'lucide-react'
import { Button } from '@project/blocks/ui/button'
import { m } from '@/i18n/messages'

export function HistoryButtons({
  revert,
  disabled,
}: {
  disabled: boolean
  revert: (forward: boolean) => void
}) {
  return (
    <>
      <Button
        disabled={disabled}
        type="button"
        size="sm"
        variant="ghost"
        onClick={() => revert(false)}
      >
        <Undo2 />
        {m.job__undo()}
      </Button>
      <Button
        disabled={disabled}
        type="button"
        size="sm"
        variant="ghost"
        onClick={() => revert(true)}
      >
        <Redo2 />
        {m.job__redo()}
      </Button>
    </>
  )
}
