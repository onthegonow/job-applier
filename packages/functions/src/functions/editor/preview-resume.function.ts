import { PreviewResumeInput, ResumePdfPreview } from '../../job-applier/resume.schemas.js'
import { previewResumePdf as previewPdf } from '../../job-applier/resume-tree.js'
import { pikkuSessionlessFunc } from '#pikku/function'

export const previewResumePdf = pikkuSessionlessFunc({
  description:
    'Print the saved résumé in memory, as its export would. It writes no file and records nothing.',
  auth: false,
  readonly: true,
  input: PreviewResumeInput,
  output: ResumePdfPreview,
  func: async ({ kysely, content }, input) => ({
    base64: (await previewPdf({ kysely, content }, input)).toString('base64'),
  }),
})
