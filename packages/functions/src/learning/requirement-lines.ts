// The table that the person sees as “Requirement responses”: every requirement with the approved
// lines that show it. The lines and their matches are kept in `approved-lines.ts`.
import type { z } from 'zod'
import type { SingletonServices } from '../application-types.js'
import { editorSnapshot, hasEditor } from '../job-applier/drafts.js'
import { jobApplierPaths } from '../job-applier/storage.js'
import { trackedJob } from '../job-applier/tracked-jobs.js'
import {
  approvedMatches,
  isTakenBack,
  requirementsOf,
  samePlace,
  takenBack,
} from './approved-lines.js'
import { linesOf } from './approvals.js'
import { messageRows } from './approved-messages.js'
import type { RequirementLines, RequirementLinesInput } from './learning.schemas.js'
import { aboutEmployer } from './letter-lines.js'
import { requirementLinks } from './requirement-relations.js'
import { readComparison } from './similar-requirements.js'

type Row = z.infer<typeof RequirementLines>['rows'][number]

/** This job's requirements in their order, then the others, each with its approved lines. */
export async function requirementLines(
  services: Pick<SingletonServices, 'kysely' | 'catalogSheets' | 'workflowService'>,
  { jobId, document }: z.infer<typeof RequirementLinesInput>,
  paths = jobApplierPaths(),
): Promise<z.infer<typeof RequirementLines>> {
  const { kysely, catalogSheets } = services
  // Messages are matched by role and person, so nothing of theirs is compared.
  if (document === 'message') return { comparison: 'done', rows: await messageRows(kysely, jobId) }
  const [job, requirements, { rows, removed, usesOf }, gone, { state }] = await Promise.all([
    trackedJob(kysely, jobId),
    requirementsOf(catalogSheets, jobId, paths),
    approvedMatches(kysely, document),
    takenBack(kysely, jobId, document),
    readComparison(services, jobId, paths),
  ])
  const linkOf = await requirementLinks(kysely, removed)
  const sides = (['us', 'eu'] as const)
    .filter((side) => hasEditor(side, paths.root))
    .map((side) => {
      const { template, fields } = editorSnapshot(side, paths.root, jobId)
      return { side, lines: linesOf(template, fields), text: Object.values(fields).join('\n') }
    })
  const own = sides.map(({ text }) => text).join('\n')

  // One line for each wording under one employer and role, with every job it was approved in.
  type Line = Pick<Row, 'text' | 'place' | 'uses' | 'fields' | 'names'> & {
    shows: Map<string, { requirement: string; status: 'covered' | 'partial' }>
  }
  const lines = new Map<string, Line>()
  for (const { section, place, text, approvedMs, ...row } of rows) {
    const uses = usesOf(text)
    if (isTakenBack(gone, { text, approvedMs }, uses)) continue
    const key = JSON.stringify([section, place, text])
    const line: Line = lines.get(key) ?? {
      ...{ text, place, uses, shows: new Map() },
      names:
        document === 'letter' && row.company !== job?.company && aboutEmployer(text, row, own)
          ? row.company
          : null,
      fields: Object.fromEntries(
        sides.map(({ side, lines: here }) => [
          side,
          here
            .filter(
              (each) =>
                each.section === section && (section !== 'bullet' || samePlace(each.place, place)),
            )
            .map(({ field }) => field),
        ]),
      ),
    }
    // What one check says it shows in full counts for more than what another says of it.
    if (line.shows.get(row.requirementId)?.status !== 'covered')
      line.shows.set(row.requirementId, { requirement: row.requirement, status: row.status })
    lines.set(key, line)
  }

  const found: Row[] = []
  const none = {
    text: '',
    place: '',
    uses: [],
    fields: {},
    names: null,
    similar: null,
    judged: null,
  }
  requirements.forEach(({ id: requirementId, text: requirement }, i) => {
    const about = { requirementId, requirement, number: i + 1 }
    const shown = [...lines.values()].flatMap(({ shows, ...line }): Row[] => {
      // It is about the employer it was written to, so this job can't use it.
      if (line.names) return []
      const known = [...shows].map(([id, { requirement: text, status }]) => ({ id, text, status }))
      const { link } = linkOf({ id: requirementId, text: requirement }, line.text, known)
      if (!link) return []
      const { shown: match, judged } = link
      return [
        {
          ...{ ...about, ...line, judged },
          status: judged ? 'similar' : match.status,
          similar: judged && match.text,
        },
      ]
    })
    const order = { covered: 0, partial: 1, similar: 2, none: 4 }
    const place = ({ status, judged }: Row) =>
      order[status] + (judged?.relation === 'overlapping' ? 1 : 0)
    shown.sort((a, b) => place(a) - place(b))
    found.push(...(shown.length ? shown : [{ ...about, ...none, status: 'none' as const }]))
  })
  const here = new Set(requirements.map(({ id }) => id))
  for (const { shows, ...line } of lines.values())
    for (const [requirementId, { requirement, status }] of shows)
      if (!here.has(requirementId) || line.names)
        found.push({
          ...{ requirementId, requirement, number: null, ...line, status },
          ...{ similar: null, judged: null },
        })
  const comparison = state === 'done' || state === 'failed' ? state : ('pending' as const)
  return { comparison, rows: found }
}
