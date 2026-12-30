// How much each résumé suggestion helps, worked out from what the reviewer judged. The assistant
// says how far a requirement is shown before and after. The label and the order follow from that.
import type { z } from 'zod'
import type { AssessmentFinding } from './assessment.schemas.js'
import type { Impact, ResumeQuestion } from './outline.schemas.js'
import type { RequirementQuote } from './requirement.schemas.js'

type Finding = z.infer<typeof AssessmentFinding>
type Status = Finding['status']
type Requirement = z.infer<typeof RequirementQuote>
type Asked = Omit<z.infer<typeof ResumeQuestion>, 'id'>
type Edit = {
  field: string
  text: string
  requirementIds?: string[]
  adds?: 'evidence' | 'wording'
}

const reached: Record<Status, number> = {
  missing: 0,
  partial: 0.5,
  covered: 1,
}

const levelOf = (gain: number): Impact['level'] =>
  gain >= 1 ? 'high' : gain > 0 ? 'medium' : 'low'
const sentences = (text: string) => text.split(/[.!?](?=\s|$)/).filter((each) => each.trim()).length

/** Whether a finding quotes something of this line of the amended résumé. */
function quotesLine(finding: Finding, field: string, lines: string[], text: string) {
  const rows = text.split('\n')
  const at = lines.indexOf(field)
  const start = rows.slice(0, at).reduce((sum, row) => sum + row.length + 1, 0)
  const end = start + rows[at].length
  return finding.quotes.filter((quote) => {
    for (let i = text.indexOf(quote); i >= 0 && i < end; i = text.indexOf(quote, i + 1))
      if (i + quote.length > start) return true
    return false
  }).length
}

/**
 * The edits by leverage: the ones that close the most gaps first, then the ones that need the fewest
 * sentences for it, and only then the ones for the higher-ranked requirements. A requirement that
 * moved is credited to one edit only: the one that cites it and holds most of the reviewer's proof.
 * An edit that adds evidence without moving anything is low, and says so. Every other edit is polish,
 * which is an impact of null.
 */
export function rankEdits<T extends Edit>(
  edits: T[],
  {
    requirements,
    before,
    after,
    lines,
    text,
  }: {
    requirements: Requirement[]
    /** In the order of the requirements, as `after` is. */
    before: Status[]
    after: Finding[]
    lines: string[]
    text: string
  },
): (T & { impact: Impact | null })[] {
  const proof = (edit: T, i: number) =>
    edit.requirementIds?.includes(requirements[i].id)
      ? quotesLine(after[i], edit.field, lines, text)
      : 0
  const credited = new Map<T, { index: number; gain: number }[]>()
  for (const [index, { status }] of after.entries()) {
    const gain = reached[status] - reached[before[index]]
    if (gain <= 0) continue
    const [best] = edits
      .map((edit) => ({ edit, proof: proof(edit, index) }))
      .filter((each) => each.proof)
      .sort((a, b) => b.proof - a.proof)
    if (best) credited.set(best.edit, [...(credited.get(best.edit) ?? []), { index, gain }])
  }
  const impactOn = (index: number, level: Impact['level'], moves: boolean): Impact => ({
    ...{ level, moves, requirementId: requirements[index].id },
    ...{ before: before[index], after: after[index].status },
  })
  return edits
    .map((edit) => {
      const moved = (credited.get(edit) ?? []).sort((a, b) => b.gain - a.gain)
      if (moved.length) {
        const total = moved.reduce((sum, { gain }) => sum + gain, 0)
        const impact = {
          ...impactOn(moved[0].index, levelOf(total), true),
          more: moved.length - 1,
        }
        return {
          edit,
          impact,
          total,
          index: Math.min(...moved.map(({ index }) => index)),
        }
      }
      const index = requirements
        .map((_, i) => i)
        .filter((i) => before[i] !== 'covered' && reached[after[i].status] >= reached[before[i]])
        .find((i) => edit.adds === 'evidence' && proof(edit, i))
      return index === undefined
        ? { edit, impact: null, total: -1, index: requirements.length }
        : {
            edit,
            impact: impactOn(index, 'low', false),
            total: 0,
            index,
          }
    })
    .sort(
      (a, b) =>
        b.total - a.total || sentences(a.edit.text) - sentences(b.edit.text) || a.index - b.index,
    )
    .map(({ edit, impact }) => ({ ...edit, impact }))
}

/**
 * The questions whose answers could close the most gaps first, by rank when equal. One about a
 * requirement that the résumé shows in full is left out, and so is one that touches a requirement the
 * person already said no to.
 */
export function rankQuestions(
  questions: Asked[],
  requirements: Requirement[],
  after: Finding[],
  declined: string[] = [],
): z.infer<typeof ResumeQuestion>[] {
  const place = (id: string) => requirements.findIndex((r) => r.id === id)
  const gain = ({ requirementIds }: Asked) =>
    requirementIds.reduce((sum, id) => sum + 1 - reached[after[place(id)].status], 0)
  const first = ({ requirementIds }: Asked) => Math.min(...requirementIds.map(place))
  return questions
    .filter((each) => !each.requirementIds.some((id) => declined.includes(id)))
    .map((each) => ({ each, gain: gain(each) }))
    .filter((found) => found.gain > 0)
    .sort((a, b) => b.gain - a.gain || first(a.each) - first(b.each))
    .map(({ each }, i) => ({ id: 'q' + (i + 1), ...each }))
}
