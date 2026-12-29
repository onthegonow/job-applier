import { z } from 'zod'
import { AssessmentResponse } from '../job-applier/assessment.schemas.js'
import { SectionPlan } from '../job-applier/outline.schemas.js'
import { JobRequirements, RequirementQuote } from '../job-applier/requirement.schemas.js'
import { RejectReason } from '../learning/learning.schemas.js'
import { JobId } from '../schemas/applications/application-cli.schemas.js'

/** What the editor sends with a save, for the record: a comment, or a decided tracked change. */
export const CommentEntry = z.object({
  id: z.string().uuid(),
  kind: z.enum(['comment', 'accept', 'reject']),
  thread: z.string().min(1).max(200),
  quote: z.string().max(12000).optional(),
  before: z.string().max(12000).optional(),
  after: z.string().max(12000).optional(),
  body: z.string().max(12000).optional(),
})

export const DocumentComment = z.object({
  id: z.string(),
  /** The assistant's suggestion for a line or a whole letter, or the person's own change or comment. */
  kind: z.enum(['suggestion', 'letter', 'change', 'comment']),
  author: z.enum(['person', 'assistant']),
  /** `replaced`: a newer draft took its place. `unknown`: it was decided, but not how. */
  state: z.enum(['open', 'accepted', 'rejected', 'replaced', 'unknown']),
  /** The decision was taken back later. */
  undone: z.boolean(),
  quote: z.string().nullable(),
  before: z.string().nullable(),
  after: z.string().nullable(),
  /** The assistant's comment on its suggestion. */
  reason: z.string().nullable(),
  rejectReason: RejectReason.nullable(),
  requirementIds: z.array(z.string()),
  /** What the person wrote. The time is null for what was written before times were kept. */
  replies: z.array(z.object({ text: z.string(), atMs: z.number().nullable() })),
  /** When it was decided. */
  atMs: z.number().nullable(),
})
export const DocumentComments = z.object({
  open: z.array(DocumentComment),
  history: z.array(DocumentComment),
})

/** What the writer of the letter was given. */
export const LetterSources = z.object({
  /** False when its generation is gone, so that only the notes saved for the job are known. */
  generated: z.boolean(),
  requirements: z.array(RequirementQuote),
  sections: z.array(SectionPlan),
  notes: z.array(
    z.object({ kind: z.string(), body: z.string(), requirements: z.array(z.string()) }),
  ),
  facts: z.array(z.string()),
  company: z.string(),
})

export const SubmissionReview = z.object({
  /** Null when the posting could not be read. */
  requirements: JobRequirements.pick({ status: true, requirements: true }).nullable(),
  assessments: z.object({ resume: AssessmentResponse, letter: AssessmentResponse }),
  letterFrom: LetterSources.nullable(),
  comments: z.object({ resume: DocumentComments, letter: DocumentComments }),
})

/** `atMs` is when the next version replaced it. */
const EarlierVersion = z.object({ id: z.string(), atMs: z.number() })
export const EarlierVersions = z.object({
  resume: z.array(EarlierVersion),
  letter: z.array(EarlierVersion),
})
export const EarlierVersionInput = z.object({
  jobId: JobId,
  document: z.enum(['resume', 'letter']),
  region: z.enum(['us', 'eu']),
  id: z.string().max(200),
})
/** A page of HTML for a résumé, and plain text for a letter. */
export const EarlierVersionText = z.object({ content: z.string() })
