import { checkApplication, prepareApplication } from './applications.js'
import { verifiedLetterExport } from './letters.js'
import type { JobApplierPaths } from './storage.js'
import type { getSubmissionForm } from './forms.js'
import type { browserWork } from './tracker.js'
import { z } from 'zod'
import { type JobState } from './tracker.schemas.js'

type Page = Awaited<ReturnType<typeof getSubmissionForm>>
type Work = Pick<
  Awaited<ReturnType<typeof browserWork>>,
  'answers' | 'jobId' | 'title' | 'company' | 'application'
>
type Job = z.infer<typeof JobState>

export function planFields(page: Page, work: Work, job: Job, paths: JobApplierPaths) {
  const plans = new Map<number, () => Promise<unknown>>()
  let resume: Awaited<ReturnType<typeof prepareApplication>> | undefined
  const packet = async () => {
    resume ??= await prepareApplication(work.jobId, undefined, paths)
    const checked = await checkApplication(work.jobId, resume.sha256, paths)
    if (
      !checked.application ||
      checked.application !== work.application ||
      checked.company !== work.company ||
      checked.position !== work.title
    )
      throw Error('Application changed')
    return checked
  }
  for (const [index, field] of page.fields.entries()) {
    const n = index + 1
    const { label, kind, context, options } = field
    if (kind === 'file') {
      if (/auto[ -]?fill/i.test(label)) continue
      const letter = field.acceptsLetter
      if (!letter && !/\b(?:r[eé]sum[eé]|cv|curriculum vitae|lebenslauf)(?!\p{L})/iu.test(label))
        continue
      if (!job.completed.includes(letter ? 'letter' : 'resume')) continue
      plans.set(n, async () => {
        const doc = await packet()
        const pdf = letter
          ? (await verifiedLetterExport(work.jobId, doc.region, paths)).pdf
          : doc.pdf
        return { file: pdf }
      })
    } else if (
      /^(privacy policy|privacy notice|data protection notice)\*?$/i.test(label.trim()) &&
      /recruitment purposes|process(?:ed|ing)? (?:my |your )?(?:personal )?data .*recruit/i.test(
        context,
      ) &&
      !/marketing|future (?:roles|opportunities)|talent pool|third.part|newsletter|certif|waiv/i.test(
        context,
      ) &&
      kind === 'radio' &&
      options.length === 2 &&
      options.includes('Yes') &&
      options.includes('No')
    ) {
      plans.set(n, async () => ({
        answer: 'Yes',
        purpose: 'Acknowledge this recruitment privacy notice only',
      }))
    } else {
      const match = work.answers.filter((a) => a.fieldId === field.fieldId && a.kind === kind)
      if (match.length === 1) plans.set(n, async () => ({ answer: match[0].answer }))
    }
  }
  return plans
}
