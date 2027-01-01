import { Criterion } from './assessment.schemas.js'
import { PostedFor } from '../employers/employers.schemas.js'
import { CompanyId, CompanyLookup } from './company.schemas.js'
import { EarlierVersions, SubmissionReview } from '../submissions/review.schemas.js'
import { Triage } from './search-priorities.schemas.js'
import { ListingGone } from '../job-search/listing-check.schemas.js'
import { ChoiceView } from '../scoring/choices.schemas.js'
import { Standing, Track } from '../scoring/tracks.schemas.js'
import { z } from 'zod'
import { JobId } from '../schemas/applications/application-cli.schemas.js'
import { FormId, EditableAnswer } from '../schemas/forms/forms.schemas.js'
export const Step = z.enum(['resume', 'form', 'letter', 'outreach'])
const Kind = z.enum(['capture', 'fill', 'lead'])
const Request = z.object({
  token: z.string(),
  kind: Kind,
  formId: FormId.optional(),
  answerIds: z.array(FormId),
  createdAt: z.string(),
})
export const FillVerification = z.object({
  formId: FormId,
  url: z.string().url(),
  fieldIds: z.array(FormId).min(1).max(250),
  answerIds: z.array(FormId).max(250),
  nextAction: z.enum(['next', 'submit']),
  /** The page has a check for robots, which only the person passes. */
  humanCheck: z.boolean().optional(),
})
/** Why a job left the list. Only “not a fit” says something about what the person wants. */
export const ArchiveReason = z.enum(['not_a_fit', 'unavailable'])
export const JobState = z.object({
  completed: z.array(Step),
  status: z.string().max(120),
  statusSetAt: z.number().int().optional(),
  baseline: z.object({ status: z.string().max(120), at: z.number().int().optional() }).optional(),
  /** What an attached interview replaced, so that taking it off again can put it back. */
  beforeInterview: z
    .object({
      interviewId: z.string(),
      /** The `statusSetAt` the interview gave. Another one means the status was set again. */
      at: z.number().int(),
      status: z.string().max(120),
      statusSetAt: z.number().int().optional(),
      baseline: z
        .object({ status: z.string().max(120), at: z.number().int().optional() })
        .optional(),
    })
    .optional(),
  applied: z.string().max(100),
  submittedAt: z.string().optional(),
  selected: z.boolean(),
  hiddenFromTracker: z.boolean().optional(),
  /** Left out for a job that was archived without a reason. */
  archived: z
    .object({ reason: ArchiveReason, by: z.enum(['person', 'app']), atMs: z.number().int() })
    .optional(),
  trackChoice: z
    .string()
    .max(50)
    .nullable()
    .optional()
    .describe(
      'The track the person put the job in, by its `trackId`, or null for none of them. It stays until they change it. An empty text lets the app choose again.',
    ),
  /** The exact documents that the person approved with the prepared application. */
  approved: z
    .object({ resumeSha256: z.string().optional(), letterVersion: z.string().optional() })
    .optional(),
  notes: z.string().max(8000),
  lead: z.string().max(200),
  profile: z.string().max(1000),
  message: z.string().max(6000),
  requests: z.array(Request),
  verifiedPages: z
    .array(
      z.object({
        formId: FormId,
        receiptId: z.string().uuid(),
        fields: z.array(z.object({ fieldId: FormId, answerId: FormId.optional() })),
      }),
    )
    .optional(),
  lastAction: z.string().max(1000),
})
export const TrackerRow = JobState.extend({
  letterPdf: z.enum(['empty', 'pending', 'ready', 'failed']).optional(),
  threadId: z.string().uuid().optional(),
  id: JobId,
  version: z.number(),
  title: z.string(),
  company: z.string(),
  companyId: CompanyId,
  companyInfo: CompanyLookup,
  /** Only when the company did not post it for itself: who the job is really with. */
  postedFor: PostedFor.optional(),
  ageAtCapture: z.string().nullable(),
  compensation: z.string().nullable(),
  url: z.string(),
  location: z.string(),
  source: z.string(),
  region: z.enum(['US', 'EU', '']),
  application: z.string(),
  downloaded: z.boolean(),
  downloadState: z.enum(['queued', 'running', 'blocked']).optional(),
  score: z.number().nullable(),
  preliminary: z.boolean().optional(),
  /** How the job scored on each factor that the person ranked, and why. */
  triage: Triage.optional(),
  /** Its track, and where it stands there. Without tracks, all jobs are one list. */
  standing: Standing,
  /** What the app took from their star or application, once it was read. */
  learned: ChoiceView.optional(),
  /** Set once the app saw that the posting takes no applications any more. */
  gone: ListingGone.optional(),
  cells: z.array(z.string()),
  cover: z.enum(['unknown', 'allowed', 'unavailable']),
  pages: z.number(),
  done: z.number(),
  total: z.number(),
})
export const TrackerInput = z.object({})
export const FocusApplicationInput = z.object({ jobId: JobId })
export const FocusApplicationResult = z.object({ focused: z.boolean() })
export const TrackerActivity = z.object({
  jobId: JobId,
  kind: z.enum(['review', 'generation', 'company', 'outreach', 'requirements']),
  document: z.string().optional(),
  state: z.enum(['queued', 'running', 'blocked']),
  step: z.string().optional(),
  threadId: z.string().uuid().optional(),
  requestId: z.string().uuid().optional(),
})
export const TrackerData = z.object({
  activity: z.array(TrackerActivity).optional(),
  /** Whether scores are being brought up to date, or a star is being read. */
  scoring: z.boolean().optional(),
  jobs: z.array(TrackerRow),
  /** In the order they were added, which ranks none above another. */
  tracks: z.array(Track.pick({ trackId: true, name: true })),
  headers: z.array(z.string()),
  importedAt: z.string(),
  tabs: z.array(z.object({ name: z.string(), rows: z.number() })),
})
export const TrackerArchiveInput = z.object({
  jobs: z.array(z.object({ jobId: JobId, version: z.number().int().min(0) })).min(1),
  reason: ArchiveReason.nullable().describe(
    'Why the person archives them, in their own judgement: `not_a_fit`, or `unavailable` for a posting that is gone. Null restores them. An archived job with another reason gets this one.',
  ),
})
export const TrackerArchiveResult = z.object({ changed: z.number().int().min(0) })
export const TrackerChange = z.object({
  jobId: JobId,
  version: z.number().int().min(0),
  resumeCriteria: z.array(Criterion).max(200).optional(),
  confirmSubmission: z.literal(true).optional(),
  verification: FillVerification.optional(),
  patch: JobState.omit({
    approved: true,
    hiddenFromTracker: true,
    statusSetAt: true,
    baseline: true,
    beforeInterview: true,
    submittedAt: true,
    requests: true,
    lastAction: true,
    verifiedPages: true,
  })
    .partial()
    .optional(),
  request: Kind.optional(),
  formId: FormId.optional(),
  answerIds: z.array(FormId).max(250).optional(),
  finish: z
    .object({
      token: z.string().uuid(),
      result: z.string().max(1000),
      /** The person checked the page: an interrupted fill did go in. */
      checked: z.literal(true).optional(),
    })
    .optional(),
})
export const BrowserWorkInput = z.object({ jobId: JobId, token: z.string().uuid() })
export const BrowserWork = z.object({
  jobId: JobId,
  version: z.number(),
  title: z.string(),
  company: z.string(),
  url: z.string(),
  application: z.string(),
  request: Request,
  answers: z.array(
    z.object({
      label: z.string(),
      context: z.string(),
      kind: z.string(),
      options: z.array(z.string()),
      answer: EditableAnswer,
    }),
  ),
})

export const SubmissionSnapshot = z.object({
  region: z.enum(['us', 'eu']),
  resume: z.string(),
  resumeHash: z.string().optional(),
  letter: z.string(),
  letterVersion: z.string(),
  /** Left out of what was sent before this was kept. */
  review: SubmissionReview.optional(),
  pages: z.array(
    z.object({
      formId: FormId,
      url: z.string(),
      fields: z.array(
        z.object({
          fieldId: FormId,
          questionId: FormId,
          label: z.string(),
          context: z.string(),
          required: z.boolean(),
          kind: z.string(),
          options: z.array(z.string()),
          verified: z.boolean(),
          answerId: FormId.optional(),
          answer: EditableAnswer.optional(),
        }),
      ),
    }),
  ),
})
const ShownDocument = z.object({ content: z.string(), sent: z.boolean() })
export const SubmissionView = z.object({
  /** Null when the job was marked as submitted without the app saving a copy. */
  snapshot: SubmissionSnapshot.omit({ review: true }).nullable(),
  region: SubmissionSnapshot.shape.region,
  /** False when `review` was not kept at submission and is read from what is saved now. */
  frozen: z.boolean(),
  review: SubmissionReview,
  /** `sent` is false when no copy was kept, and this is the text the app has now. */
  documents: z.object({ resume: ShownDocument, letter: ShownDocument }),
  versions: EarlierVersions,
})
