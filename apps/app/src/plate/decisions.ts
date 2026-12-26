import type {
  DecisionDetails,
  RejectReason,
} from '../../../../packages/functions/src/learning/learning.schemas'
import type { z } from 'zod'

export type Reason = z.infer<typeof RejectReason>
export type Decided = Record<string, z.infer<typeof DecisionDetails>>

/** What one click decided. Your own tracked changes in the same click are not suggestions. */
export function decided(
  ids: string[],
  accept: boolean,
  proposals: { field: string }[],
  opened: ReadonlySet<string>,
  threads: { id: string; reason?: Reason }[],
): Decided {
  const fields = ids.filter((id) => proposals.some((p) => p.field === id))
  return Object.fromEntries(
    fields.map((field) => [
      field,
      {
        action: accept ? 'accept' : 'reject',
        batch: fields.length,
        opened: opened.has(field),
        reason: accept ? undefined : threads.find((thread) => thread.id === field)?.reason,
      },
    ]),
  )
}

/** The decisions one save carries: suggestions settled since the last save, or opened again. */
export function decisionsOf(
  proposals: { field: string }[],
  prior: string[],
  snapshot: { pending: string[]; decided: Decided },
  run: string,
) {
  return proposals
    .filter((c) => prior.includes(c.field) !== snapshot.pending.includes(c.field))
    .map(({ field }) =>
      snapshot.pending.includes(field)
        ? { field, run, reopen: true }
        : { ...snapshot.decided[field], field, run, reopen: false },
    )
}
