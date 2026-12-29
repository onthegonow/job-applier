import type { ReactNode } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { Badge } from '@project/blocks/ui/badge'
import { Button } from '@project/blocks/ui/button'
import { Item, ItemActions, ItemContent } from '@project/blocks/ui/item'
import { PriorityHandle } from '@/components/editor/PriorityHandle'
import { asI18n, m } from '@/i18n/messages'

/** One row of an order: drag it, use its buttons, or the arrow keys on its handle. */
export function RankRow({
  id,
  name,
  position,
  rank = position,
  count,
  top,
  up = position > 1,
  down = position < count,
  onMove,
  onStep,
  actions,
  steps,
  children,
}: {
  /** Names its controls, so that the one in use keeps the focus when the row moves. */
  id: string
  name: string
  position: number
  /** Its place. Rows that are tied share one, and one that does not count has none. */
  rank?: number | null
  count: number
  /** Whether it is one of those that count most. */
  top: boolean
  up?: boolean
  down?: boolean
  onMove: (to: number) => void
  /** `part` is the control that was used, for the focus. */
  onStep: (by: -1 | 1, part: string) => void
  actions?: ReactNode
  /** Buttons in place of up and down. */
  steps?: ReactNode
  children: ReactNode
}) {
  const place = String(rank)
  // Never disabled, only marked so: a disabled button would lose the focus at the end of the list.
  const button = (by: -1 | 1, able: boolean) => {
    const label = by < 0 ? m.targets__up({ name }) : m.targets__down({ name })
    return (
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        title={label}
        aria-label={label}
        aria-disabled={!able}
        data-focus={id + (by < 0 ? ':up' : ':down')}
        onClick={() => able && onStep(by, by < 0 ? ':up' : ':down')}
      >
        {by < 0 ? <ArrowUp /> : <ArrowDown />}
      </Button>
    )
  }
  return (
    <Item asChild size="row" variant="ranked">
      <li>
        <PriorityHandle
          size="icon-xs"
          position={position}
          count={count}
          text={name}
          label={m.targets__drag({ name })}
          focusId={id + ':handle'}
          onMove={onMove}
          onStep={(by) => onStep(by, ':handle')}
        />
        <Badge variant={top ? 'default' : 'outline'} className="mt-1 h-5 w-7">
          {rank !== null && (
            <>
              <span className="sr-only">{m.targets__place()}</span>
              {asI18n(place)}
            </>
          )}
        </Badge>
        <ItemContent className="my-1 min-w-0">{children}</ItemContent>
        <ItemActions>
          <div className="flex">
            {actions}
            {steps ?? (
              <>
                {button(-1, up)}
                {button(1, down)}
              </>
            )}
          </div>
        </ItemActions>
      </li>
    </Item>
  )
}
