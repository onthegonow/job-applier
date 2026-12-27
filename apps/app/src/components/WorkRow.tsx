import { CircleHelp, Clock3, Inbox, LoaderCircle, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { asI18n, m } from '@/i18n/messages'

export type WorkState =
  | 'running'
  | 'queued'
  | 'waiting'
  | 'blocked'
  | 'stalled'
  | 'unknown'
  | 'last'

const icons = {
  running: LoaderCircle,
  queued: Clock3,
  waiting: Clock3,
  blocked: TriangleAlert,
  stalled: TriangleAlert,
  unknown: CircleHelp,
  last: Inbox,
}

/**
 * One row of Working or Done. It only shows what it is given: the tray decides the words, the
 * links and the controls.
 */
export function WorkRow({
  state,
  label,
  note,
  percent,
  where,
  children,
}: {
  state: WorkState
  label: string
  /** The step or the wait, in a few words. */
  note?: string
  /** Left out until the work has started and has parts to count. */
  percent?: number | null
  /** The opportunity this belongs to, as links. */
  where?: ReactNode
  children?: ReactNode
}) {
  const Icon = icons[state]
  const alarming = state === 'blocked' || state === 'stalled'
  return (
    <li className="space-y-2 py-2">
      <div className="flex items-center gap-2">
        <Icon
          aria-hidden
          className={
            alarming
              ? 'size-4 shrink-0 text-attention'
              : state === 'running'
                ? 'size-4 shrink-0 motion-safe:animate-spin'
                : 'size-4 shrink-0'
          }
        />
        <span className="min-w-0 flex-1">
          <span className="font-medium">{asI18n(label)}</span>
          {note && <span className="text-muted-foreground"> · {asI18n(note)}</span>}
        </span>
        {typeof percent === 'number' && (
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {m.activity__percent({ percent })}
          </span>
        )}
      </div>
      {where && <div className="flex flex-wrap items-baseline gap-x-2">{where}</div>}
      {children}
    </li>
  )
}
