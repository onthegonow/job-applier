import { prepareApplication, reviewApplicationPacket, type Documents } from './applications.js'
import { readDraft, syncLetterPdf, verifiedLetterExport } from './letters.js'
import type { JobApplierPaths } from './storage.js'
import { formUrl, type getSubmissionForm } from './forms.js'
import type { browserWork } from './tracker.js'

type Page = Awaited<ReturnType<typeof getSubmissionForm>>
type Work = Pick<
  Awaited<ReturnType<typeof browserWork>>,
  'answers' | 'jobId' | 'title' | 'company' | 'application'
>

/** The document that a file field takes, if it is one of the two. */
function documentFor({ kind, label, acceptsLetter }: Page['fields'][number]) {
  if (kind !== 'file' || /auto[ -]?fill/i.test(label)) return
  if (acceptsLetter) return 'letter'
  return /\b(?:r[eé]sum[eé]|cv|curriculum vitae|lebenslauf)(?!\p{L})/iu.test(label)
    ? 'resume'
    : undefined
}

export const withheldReasons = ['documentChanged', 'documentUnapproved'] as const
/** Why a document that this page asks for is not attached, for the person to read. */
export function withheldDocument(
  page: Pick<Page, 'fields'>,
  documents: Documents,
): (typeof withheldReasons)[number] | undefined {
  const states = page.fields.map((field) => {
    const document = documentFor(field)
    return document && documents[document]
  })
  if (states.includes('changed')) return 'documentChanged'
  return states.includes('unapproved') ? 'documentUnapproved' : undefined
}

/**
 * The person's own yes, in words for the worker that enters it. `agreedAt` is when they turned on
 * their consent in Settings.
 */
function consentTo({ origin, approvedAt }: Work['answers'][number], agreedAt: number | null) {
  const standing = origin === 'privacySetting' && agreedAt !== null
  return {
    givenBy: 'the user',
    givenAt: standing ? new Date(agreedAt).toISOString() : approvedAt,
    how: standing
      ? 'Standing consent in Job Applier’s Settings: “Agree to employers’ privacy and data storage terms”, for every application.'
      : 'The user approved this exact answer for this application in Job Applier.',
    covers: 'Only this field, with exactly this answer.',
  }
}

export function planFields(
  page: Page,
  work: Work,
  documents: Documents,
  paths: JobApplierPaths,
  agreedAt: number | null = null,
) {
  const plans = new Map<number, () => Promise<unknown>>()
  const { resumeSha256, letterVersion } = documents.approved ?? {}
  const packet = async () => {
    const { jobId } = work
    // An approved résumé is attached as it was approved. It is never made anew.
    const sha256 = resumeSha256 ?? (await prepareApplication(jobId, undefined, paths)).sha256
    const checked = await reviewApplicationPacket(jobId, sha256, paths)
    if (
      // The form that was read is where it goes, unless another address was set for this job.
      (checked.application && formUrl(checked.application) !== work.application) ||
      checked.company !== work.company ||
      checked.position !== work.title
    )
      throw Error('Application changed')
    return checked
  }
  const letter = async () => {
    const { region } = await packet()
    const version = letterVersion ?? readDraft(work.jobId, paths).version
    // Its own run may not have made the PDF yet. One that is there is kept.
    await syncLetterPdf(work.jobId, version, async () => true, paths)
    return verifiedLetterExport(work.jobId, region, paths)
  }
  for (const [index, field] of page.fields.entries()) {
    const n = index + 1
    if (field.kind === 'file') {
      const document = documentFor(field)
      if (!document || documents[document] !== 'ready') continue
      plans.set(n, async () => ({
        file: (await (document === 'letter' ? letter() : packet())).pdf,
      }))
      continue
    }
    const match = work.answers.filter((a) => a.fieldId === field.fieldId && a.kind === field.kind)
    if (match.length !== 1) continue
    const [approved] = match
    const { answer } = approved
    plans.set(n, async () =>
      field.privacy ? { answer, consent: consentTo(approved, agreedAt) } : { answer },
    )
  }
  return plans
}
