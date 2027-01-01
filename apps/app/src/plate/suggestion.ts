import { diffArrays } from 'diff'
import type { Impact } from '../../../../packages/functions/src/job-applier/outline.schemas'

export type Suggestion = {
  /** Its name, where one field has several: those of a letter. */
  id?: string
  field: string
  /** Where a change of a letter starts in the text. A résumé's covers its whole field. */
  at?: number
  text: string
  /** What the line said when this was written. */
  original?: string
  reason: string
  requirementIds: string[]
  /** Null for polish. Left out for the person's own changes and in older proposals. */
  impact?: Impact | null
  /** A shorter line that the page limit needs, so it is shown with the edits that help. */
  forPage?: boolean
  /** The job whose résumé has exactly this line, approved by the person. */
  approvedFor?: string
  /** The approved line that this one adapts, and the job it is from. */
  adaptedFrom?: { text: string; from: string }
  placeholder?: string
  example?: string
}

export const idOf = ({ id, field }: { id?: string; field: string }) => id ?? field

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

type Tagged = { text: string; from: string; earlier?: string }[]
export type GeneratedLetter = { text: string; reused?: Tagged; adapted?: Tagged }
/** Each with the empty line before it, so that the last one can come or go by itself. */
const paragraphs = (text: string) => text.split(/(?=(?<!\n)\n\s*\n)/u)
/** What a new letter changes in the text that is there: one suggestion for each paragraph. */
export function letterSuggestions(before: string, { text, reused, adapted }: GeneratedLetter) {
  const found: Suggestion[] = []
  let at = 0
  let old: string[] = []
  let now: string[] = []
  function flush() {
    for (let i = 0; i < Math.max(old.length, now.length); i++) {
      const [original, next] = [old[i] ?? '', now[i] ?? '']
      // The empty line before both stays as it is.
      const gap = /^\s*/u.exec(original)![0]
      const same = original && next.startsWith(gap) ? gap.length : 0
      const change = next.slice(same)
      const from = (tagged?: Tagged) => tagged?.find((each) => change.includes(each.text))
      const other = from(adapted)
      found.push({
        ...{ id: 'letter:' + (found.length + 1), field: 'letter', at: at + same },
        ...{ original: original.slice(same), text: change },
        ...{ reason: '', requirementIds: [], approvedFor: from(reused)?.from },
        adaptedFrom: other && { text: other.earlier ?? other.text, from: other.from },
      })
      at += original.length
    }
    old = []
    now = []
  }
  for (const { value, added, removed } of diffArrays(paragraphs(before), paragraphs(text))) {
    if (removed) old = value
    else if (added) now = value
    else {
      flush()
      at += value.join('').length
    }
  }
  flush()
  return found
}
