// Links the table of approved lines to the open editors: each editor says which text it has and how
// to put a line in, and the table's “Use” calls that. Nothing here is stored.
import { useMemo, useSyncExternalStore } from 'react'

export type ReusedLine = {
  text: string
  /** The job it is from. */
  from: string
  /** The requirement of this job it is used for. */
  requirementIds: string[]
}
export type LineTarget = {
  texts: Record<string, string>
  /** The fields with a suggestion that nobody decided on. */
  open: ReadonlySet<string>
  /** Whether nothing can be changed now. */
  locked: boolean
  /** Puts the line in place of a field of the résumé, or at the cursor of the letter. */
  use: (line: ReusedLine, field?: string) => void
}
type Kind = 'resume' | 'letter'
let targets: ReadonlyMap<string, LineTarget> = new Map()
const listeners = new Set<() => void>()

export const targetKey = (jobId: string, kind: Kind, region: string) =>
  [jobId, kind, region].join(':')
export function setLineTarget(key: string, target?: LineTarget) {
  const next = new Map(targets)
  if (target) next.set(key, target)
  else next.delete(key)
  targets = next
  for (const tell of listeners) tell()
}
const subscribe = (tell: () => void) => {
  listeners.add(tell)
  return () => void listeners.delete(tell)
}
/** The open editors of one document of a job, by region. */
export function useLineTargets(jobId: string, kind: Kind) {
  const all = useSyncExternalStore(subscribe, () => targets)
  return useMemo(
    () =>
      (['us', 'eu'] as const).flatMap((region) => {
        const target = all.get(targetKey(jobId, kind, region))
        return target ? [{ region, ...target }] : []
      }),
    [all, jobId, kind],
  )
}
