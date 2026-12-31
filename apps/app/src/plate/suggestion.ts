import type { Impact } from '../../../../packages/functions/src/job-applier/outline.schemas'

export type Suggestion = {
  field: string
  text: string
  /** What the line said when this was written. */
  original?: string
  reason: string
  requirementIds: string[]
  /** Null for polish. Left out for the person's own changes and in older proposals. */
  impact?: Impact | null
  /** The job whose résumé has exactly this line, approved by the person. */
  approvedFor?: string
  /** The approved line that this one adapts, and the job it is from. */
  adaptedFrom?: { text: string; from: string }
  placeholder?: string
  example?: string
}

type LiveChange = Pick<Suggestion, 'field' | 'text'> & Partial<Suggestion>
/**
 * The changes to show. One whose line says something else than when it was written is left out: it
 * would put back what the person rewrote. `outdated` counts those.
 */
export function resumeSuggestions(
  changes: LiveChange[],
  fields: Record<string, string>,
  run: string,
  resolved?: Record<string, string>,
) {
  const undecided = changes.filter(({ field }) => resolved?.[field] !== run)
  const open = undecided.filter(({ field, text, placeholder, original = fields[field] }) =>
    fields[field] === text
      ? !!placeholder
      : Object.hasOwn(fields, field) && fields[field] === original,
  )
  return {
    suggestions: open.map((c): Suggestion => ({
      ...c,
      reason: c.reason ?? '',
      requirementIds: c.requirementIds ?? [],
    })),
    outdated: undecided.filter((c) => !open.includes(c) && fields[c.field] !== c.text).length,
  }
}
