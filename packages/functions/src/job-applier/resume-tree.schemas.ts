import { z } from 'zod'

const id = z.string().min(1).max(100)
const name = z.string().trim().min(1).max(200)
const jobId = z.string().regex(/^\d{1,32}$/)
const label = z.string().trim().toLowerCase().min(1).max(40)
const note = z.string().trim().max(1000)
const exportFolder = z
  .string()
  .max(1024)
  .describe('The full path of a folder for its PDFs, only when the person names one.')

const PdfFile = z.object({ path: z.string(), exists: z.boolean() })
export const ResumeNode = z.object({
  id,
  name: z.string(),
  /** What to call it: its name, with the job or role added when others have the same name. */
  displayName: z.string(),
  /** `main`, `role`, `opportunity`, or another word of the person's. */
  label: z.string(),
  /** The ID of the résumé it was forked from. */
  parent: z.string().nullable(),
  jobId: z.string().nullable(),
  region: z.enum(['US', 'EU']),
  isDefault: z.boolean(),
  location: z.string(),
  role: z.string(),
  industry: z.string(),
  headline: z.string(),
  description: z.string(),
  /** It has unresolved [[prompts]], so it can be neither submitted nor merged. */
  placeholder: z.boolean(),
  /** False when the app has no text of it, for example when only its PDF is left. */
  editable: z.boolean(),
  /** Whether the editor opens it: a main one, or the one its job's application uses. */
  inEditor: z.boolean(),
  /** The person's own folder that its PDFs are exported to. */
  exportFolder: z.string(),
  pdf: PdfFile,
  letterPdf: PdfFile.nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
})
export const ListResumesInput = z.object({})
export const ResumeTree = z.object({
  /** Each résumé is followed by its forks. */
  resumes: z.array(ResumeNode),
  /** Where the folders for exported PDFs are made. */
  folder: z.string(),
  /** For the main agent: how to talk about these and what to ask. */
  guide: z.string(),
})

export const SetMainResumeInput = z.object({
  resume: id.describe('Its ID from listResumes.'),
  isDefault: z
    .boolean()
    .optional()
    .describe(
      'True only if the person wants forkResume to fall back on it when no `parent` is given and the job’s location does not settle it.',
    ),
  name: name.optional().describe('A new name, such as "EU main".'),
})
export const UpdateResumeInput = SetMainResumeInput.extend({
  label: label.optional().describe('`main`, `role`, `opportunity`, or any word the person uses.'),
  parent: id.nullable().optional().describe('ID of another résumé it belongs under, or null.'),
  jobId: jobId.nullable().optional().describe('The job it is for, or null for none.'),
  description: note.optional(),
  location: note.optional().describe('The place it is for, in the person’s words.'),
  role: note.optional().describe('The kind of role it is for, in the person’s words.'),
  industry: note.optional().describe('The industry it is for, in the person’s words.'),
  exportFolder: exportFolder.optional(),
})
export const ResumeFolderInput = z.object({
  folder: z.string().min(1).max(1024).describe('The full path. `~` is the home folder.'),
})
export const ResumeFolder = z.object({ folder: z.string() })

export const ForkResumeInput = z.object({
  parent: id
    .optional()
    .describe(
      'ID of the résumé to start from, any one of them. Leave it out for a job, and the app starts from the branch for the job’s role and industry under the main for its location, or else from that main. Give it when the person names one, or when a role fork under that main fits although its words differ from the job’s.',
    ),
  label: label
    .optional()
    .describe('`role` for a kind of role, `opportunity` for one job, or a word of the person’s.'),
  name: name
    .optional()
    .describe('Such as "EU – Enterprise Sales". Without it, a fork for a job is named after that.'),
  jobId: jobId.optional().describe('The job it is for, if it is for one.'),
  description: note.optional().describe('What it is for, in a sentence.'),
  location: note.optional().describe('The place it is for, in the person’s words.'),
  role: note.optional().describe('The kind of role it is for, in the person’s words.'),
  industry: note.optional().describe('The industry it is for, in the person’s words.'),
  paper: z
    .enum(['letter', 'a4'])
    .optional()
    .describe('Only to change it: `letter` for the US and Canada, `a4` elsewhere.'),
  exportFolder: exportFolder.optional(),
})
export const ForkResumeOutput = z.object({
  resume: ResumeNode,
  /** False when this fork was there already. */
  created: z.boolean(),
})

const field = z.string().regex(/^t\d+(?:b\d+)?$/)
export const PreviewMergeInput = z.object({
  resume: id.describe('ID of the fork whose wording is better.'),
  into: id
    .optional()
    .describe(
      'ID of the résumé to change: its parent, which is the default, one further up, or another one the person names.',
    ),
  only: z
    .array(field)
    .max(500)
    .optional()
    .describe('The `field` of each change the person wants. Leave it out for all of them.'),
})
export const MergeChange = z.object({
  field,
  /** Empty for a new line. */
  before: z.string(),
  /** Empty for a line that goes away. */
  after: z.string(),
})
export const MergePreview = z.object({
  resume: z.object({ id, name: z.string() }),
  into: z.object({ id, name: z.string() }),
  changes: z.array(MergeChange),
  /** Text of the fork that has no matching place in the other résumé. It is not merged. */
  unplaced: z.array(z.string()),
  /** Why this cannot be merged now, or null. */
  problem: z.string().nullable(),
  /** Names exactly these changes. Pass it to mergeResumeUp. */
  preview: z.string(),
})
export const MergeResumeInput = PreviewMergeInput.extend({
  preview: z.string().length(64).describe('From the previewResumeMerge that the person saw.'),
  approved: z.literal(true).describe('Only after the person said yes to exactly these changes.'),
})
export const MergeResult = z.object({
  into: ResumeNode,
  /** How many lines changed. */
  merged: z.number(),
})

const text = z
  .string()
  .nullish()
  .transform((value) => value ?? '')
/** A file that lists résumés made elsewhere, with the paths of their drafts and templates. */
export const ResumeHandoff = z.object({
  editable: z
    .array(
      z.object({
        name,
        parent: z.string().nullable(),
        job_id: jobId.nullable(),
        headline: text,
        description: text,
        draft: z.string(),
        template: z.string(),
        pdf_snapshot: z.string().nullish(),
      }),
    )
    .max(1000),
  snapshot_only: z
    .array(z.object({ job_id: jobId, name, pdf: z.string() }))
    .max(1000)
    .default([]),
})
export const HandoffDraft = z.record(field, z.string().max(4000))
export const ImportResumesInput = z.object({
  path: z.string().max(1024).describe('The full path of the handoff file, which ends in .json.'),
})
export const ResumePdf = z.object({
  id,
  /** Its displayName. */
  name: z.string(),
  /** Where its PDF is, or would be. */
  path: z.string(),
  /** `kept` was up to date. `skipped` has none, for the reason in `note`. `pending` is for the next call. */
  state: z.enum(['written', 'kept', 'skipped', 'pending']),
  note: z.string().nullable(),
})
export const ExportResumePdfsInput = z.object({
  resume: id.optional().describe('ID of the only résumé to export. Without it, all of them are.'),
})
export const ExportResumePdfsOutput = z.object({ pdfs: z.array(ResumePdf) })
export const ExportLetterPdfInput = z.object({
  jobId: jobId.describe('The job the cover letter is for.'),
})
export const ExportLetterPdfOutput = ResumePdf.pick({ path: true, note: true }).extend({
  /** `kept` was up to date. `skipped` was not made, for the reason in `note`. */
  state: ResumePdf.shape.state.exclude(['pending']),
})
export const ImportResumesOutput = z.object({
  added: z.array(z.string()),
  /** Already there, so its text was left alone. `differs` when the file has other text. */
  kept: z.array(z.object({ name: z.string(), differs: z.boolean() })),
  /** The PDF of each résumé in the file. */
  pdfs: z.array(ResumePdf),
})
