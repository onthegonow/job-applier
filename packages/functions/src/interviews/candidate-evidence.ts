import { load } from 'cheerio'
import { NotFoundError } from '#pikku/error'
import type { SingletonServices } from '#pikku/function'
import { clientRules, postedForOf } from '../employers/posted-for.js'
import { savedNotes } from '../job-applier/document-evidence.js'
import { editorSnapshot, hasEditor, renderDraft } from '../job-applier/drafts.js'
import { listApprovedFormEvidence } from '../job-applier/forms.js'
import { mainResumeText } from '../job-applier/resume-reading.js'
import { jobApplierPaths } from '../job-applier/storage.js'

type Services = Pick<SingletonServices, 'kysely' | 'content' | 'catalogSheets'>
/** What the person has said about their own work. Nothing the app drafted for one job is here. */
export type Evidence = {
  /** `postedFor` only where the company posted the job for somebody else. */
  role: { company: string; title: string; postedFor?: string } | null
  round: string
  resume: string
  answers: string[]
  notes: string[]
}

/** The main résumé in use, or the text of the saved file until it is approved. */
export async function resumeOf({ kysely, content }: Pick<Services, 'kysely' | 'content'>) {
  const { root } = jobApplierPaths()
  const region = (['us', 'eu'] as const).find((each) => hasEditor(each, root))
  if (region) {
    const { template, fields } = editorSnapshot(region, root)
    const $ = load(renderDraft(template, fields))
    // The header holds the contact details, which no answer needs.
    $('script,style,noscript,header').remove()
    $('li,p,article,section,h1,h2,h3,h4,div,br').append('\n')
    // A placeholder is a gap the person has still to fill, not something they did.
    return $('body')
      .text()
      .replace(/\[\[[^\]]*\]\]/g, '')
  }
  try {
    return (await mainResumeText({ kysely, content })).text
  } catch (error) {
    if (error instanceof NotFoundError) return ''
    throw error
  }
}

export async function candidateEvidence(
  services: Services,
  interviewId: string,
): Promise<Evidence> {
  const { kysely, catalogSheets } = services
  const { jobId, round } = await kysely
    .selectFrom('jobApplierInterviews')
    .select(['jobId', 'round'])
    .where('id', '=', interviewId)
    .executeTakeFirstOrThrow(() => new NotFoundError('Interview not found.'))
  const [resume, approved, notes, role] = await Promise.all([
    resumeOf(services),
    listApprovedFormEvidence(catalogSheets),
    jobId ? savedNotes(kysely, jobId, []) : [],
    jobId
      ? kysely
          .selectFrom('jobApplierJobs as j')
          .innerJoin('jobApplierCompanies as c', 'c.companyId', 'j.companyId')
          .select(['c.name as company', 'j.title', 'j.postedForJson', 'j.postedForChoiceJson'])
          .where('j.jobId', '=', jobId)
          .executeTakeFirst()
      : undefined,
  ])
  const lines = resume.split('\n').map((line) => line.replace(/\s+/g, ' ').trim())
  const client = postedForOf(role)
  return {
    role: role
      ? {
          ...{ company: role.company, title: role.title },
          ...(client && { postedFor: clientRules(role.company, client) }),
        }
      : null,
    round,
    resume: lines.filter(Boolean).join('\n'),
    answers: approved.map((each) => each.question + ' — ' + each.answer),
    notes: notes.filter((note) => note.kind === 'dictation').map((note) => note.body),
  }
}
