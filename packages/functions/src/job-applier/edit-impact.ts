// How much each résumé suggestion helps, worked out from what the reviewer judged. The assistant
// says how far a requirement is shown before and after. The label and the order follow from that.
import type { z } from 'zod'
import type { AssessmentFinding } from './assessment.schemas.js'
import type { EditImpact, ResumeQuestion } from './outline.schemas.js'
import type { RequirementQuote } from './requirement.schemas.js'

type Finding = z.infer<typeof AssessmentFinding>
type Status = Finding['status']
type Requirement = z.infer<typeof RequirementQuote>
type Impact = z.infer<typeof EditImpact>
type Asked = Omit<z.infer<typeof ResumeQuestion>, 'id'>
type Edit = {
  field: string
  requirementIds?: string[]
  adds?: 'evidence' | 'wording'
}

const reached: Record<Status, number> = {
  missing: 0,
  partial: 0.5,
  covered: 1,
}

/** Up to 1. The first third of the list, and always the first three, counts in full. */
export function weightOf(requirements: Requirement[], index: number) {
  const third = Math.max(3, Math.ceil(requirements.length / 3))
  const rank = index < third ? 1 : index < 2 * third ? 0.7 : 0.4
  return rank * (requirements[index].importance === 'preferred' ? 0.5 : 1)
}
export const levelOf = (score: number): Impact['level'] =>
  score >= 0.5 ? 'high' : score >= 0.25 ? 'medium' : 'low'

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
 * The edits, most helpful first. A requirement that moved is credited to one edit only: the one that
 * cites it and holds most of the reviewer's proof. An edit that adds evidence without moving anything
 * is low, and says so. Every other edit is polish, which is an impact of null.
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
  const credited = new Map<T, { index: number; score: number }[]>()
  for (const [index, { status }] of after.entries()) {
    const score = weightOf(requirements, index) * (reached[status] - reached[before[index]])
    if (score <= 0) continue
    const [best] = edits
      .map((edit) => ({ edit, proof: proof(edit, index) }))
      .filter((each) => each.proof)
      .sort((a, b) => b.proof - a.proof)
    if (best) credited.set(best.edit, [...(credited.get(best.edit) ?? []), { index, score }])
  }
  const impactOn = (index: number, level: Impact['level'], moves: boolean): Impact => ({
    ...{ level, moves, requirementId: requirements[index].id },
    ...{ before: before[index], after: after[index].status },
  })
  const steps = { high: 3, medium: 2, low: 1 }
  return edits
    .map((edit) => {
      const moved = (credited.get(edit) ?? []).sort((a, b) => b.score - a.score)
      if (moved.length) {
        const total = moved.reduce((sum, { score }) => sum + score, 0)
        const impact = impactOn(moved[0].index, levelOf(moved[0].score), true)
        return {
          edit,
          impact,
          step: steps[impact.level],
          total,
          index: moved[0].index,
        }
      }
      const [index] = requirements
        .map((_, i) => i)
        .filter((i) => before[i] !== 'covered' && reached[after[i].status] >= reached[before[i]])
        .filter((i) => edit.adds === 'evidence' && proof(edit, i))
        .sort((a, b) => weightOf(requirements, b) - weightOf(requirements, a))
      return index === undefined
        ? { edit, impact: null, step: 0, total: 0, index: requirements.length }
        : {
            edit,
            impact: impactOn(index, 'low', false),
            step: 1,
            total: 0,
            index,
          }
    })
    .sort((a, b) => b.step - a.step || b.total - a.total || a.index - b.index)
    .map(({ edit, impact }) => ({ ...edit, impact }))
}

/**
 * The questions whose answer would help most, first. One about a requirement that the résumé shows in
 * full is left out, and so is one that touches a requirement the person already said no to.
 */
export function rankQuestions(
  questions: Asked[],
  requirements: Requirement[],
  after: Finding[],
  declined: string[] = [],
): z.infer<typeof ResumeQuestion>[] {
  const gain = ({ requirementIds }: Asked) =>
    Math.max(
      ...requirementIds.map((id) => {
        const index = requirements.findIndex((r) => r.id === id)
        return weightOf(requirements, index) * (1 - reached[after[index].status])
      }),
    )
  return questions
    .filter((each) => !each.requirementIds.some((id) => declined.includes(id)))
    .map((each) => ({ each, gain: gain(each) }))
    .filter((found) => found.gain > 0)
    .sort((a, b) => b.gain - a.gain)
    .map(({ each }, i) => ({ id: 'q' + (i + 1), ...each }))
}
