import { z } from 'zod'
import { JobKey, LetterRegion } from './letter.schemas.js'
import { AssessmentFinding } from './assessment.schemas.js'
import { ErrorCode } from '../providers/contract.js'
import { RequirementQuote } from './requirement.schemas.js'

export const SectionKey = z.enum(['opening', 'primary', 'secondary', 'distinct', 'closing'])
export const Section = z.object({ key: SectionKey, instruction: z.string().trim().min(1).max(900) })
export const Outline = z.array(Section).length(5)
export const OutlineKey = JobKey.extend({ region: LetterRegion })
export const OutlineSave = OutlineKey.extend({
  scope: z.enum(['default', 'job', 'inherit']),
  sections: Outline,
  revision: z.string(),
})
export const SectionPlan = Section.extend({
  criteria: z.array(z.string()),
  evidence: z.array(z.string()),
})
export const OutlineView = OutlineKey.extend({
  defaults: Outline,
  custom: z.boolean(),
  sections: z.array(SectionPlan),
  revision: z.string(),
  /** The saved letter this was read with. Together with `contextHash` it starts a generation. */
  version: z.string(),
  contextHash: z.string(),
  runId: z.string().nullable(),
})
export const DocumentKey = OutlineKey.extend({ document: z.enum(['letter', 'resume']) })
export const ResumePlan = OutlineKey.extend({
  branched: z.boolean(),
  version: z.string(),
  contextHash: z.string(),
  runId: z.string().nullable(),
})
export const EditableField = z.object({ field: z.string(), text: z.string() })
export const Changes = z
  .array(
    EditableField.extend({
      text: z.string().trim().min(1).max(4000),
      original: z.string().optional(),
      placeholder: z.string().trim().min(1).max(400).optional(),
      example: z.string().trim().min(1).max(600).optional(),
      reason: z.string().trim().min(1).max(600).optional(),
      requirementIds: z.array(z.string().min(1)).max(100).optional(),
      // Labels of the preferences that shaped this change. A bad list never fails the draft.
      rules: z.array(z.string()).optional().catch(undefined),
    }),
  )
  .max(100)
export const GenerationKey = DocumentKey.extend({ version: z.string(), contextHash: z.string() })
export const StartGeneration = GenerationKey.extend({ replace: z.boolean() })
export const DocumentContext = GenerationKey.extend({
  sourceHash: z.string(),
  company: z.string(),
  title: z.string(),
  name: z.string(),
  resume: z.string(),
  description: z.string(),
  profileFacts: z.array(z.string()),
  voiceReference: z.string().trim().min(1).max(12000).optional(),
  companyInfo: z.string(),
  requirements: z.array(RequirementQuote),
  /** They come from the headings of the posting, because the assistant has not read it. */
  estimated: z.boolean().optional(),
  sections: z.array(SectionPlan),
  years: z.string(),
  source: z.string(),
  notes: z.string(),
  headlineField: z.string().optional(),
  editable: z.array(EditableField),
  lines: z.array(z.string()),
  /** Only when the person stated a length. */
  maxPages: z.number().optional(),
})
export const Written = DocumentContext.extend({
  text: z.string().min(1).max(50000),
  changes: Changes,
})
export const Critique = z.object({
  opening: z.string().min(1),
  proof: z.string().min(1),
  stiffness: z.string().min(1),
  flow: z.string().min(1),
  specificity: z.string().min(1),
  coverage: z.string().min(1),
  accuracy: z.string().min(1),
  economy: z.string().min(1),
})
export const Verification = z.object({
  openingSupported: z.boolean(),
  factsSupported: z.boolean(),
  concerns: z.array(z.string().min(1)),
  findings: z.array(AssessmentFinding),
})
export const Proposal = GenerationKey.extend({
  source: z.string(),
  text: z.string(),
  changes: Changes,
  critique: Critique,
  validation: Verification,
  eligible: z.boolean(),
  /** The saved letter's version, when it has exactly this text. */
  appliedVersion: z.string().optional(),
})
const Assistant = z.object({ provider: z.string() })
const AssistantTask = z.object({ taskId: z.string(), provider: z.string() })
export const DraftRequest = Assistant.extend({ data: DocumentContext })
export const DraftAnswer = z.object({ data: DocumentContext, task: AssistantTask })
export const ReviewRequest = Assistant.extend({ data: Written })
export const ReviewAnswer = z.object({ data: Written, task: AssistantTask })
export const ReviewedDocument = z.object({
  data: Written,
  result: Proposal,
})
export const DecideProposal = z.object({
  jobId: JobKey.shape.id.describe('The job the document is for.'),
  document: DocumentKey.shape.document,
  runId: z
    .string()
    .min(1)
    .max(128)
    .describe('The generation whose proposal the person saw, as getDocumentGeneration was asked.'),
  approve: z.boolean().describe('Their answer to the whole proposal.'),
  omitPlaceholders: z
    .boolean()
    .optional()
    .describe(
      'For a résumé, only when the person does not want to give the details that `placeholder` asks for: the text is accepted without the [[prompts]].',
    ),
})
export const DecidedProposal = z.object({
  /** `already` when nothing was waiting any more, so nothing changed. */
  state: z.enum(['accepted', 'declined', 'already']),
  /** The lines of the résumé that changed now. */
  changes: z.array(z.object({ before: z.string(), after: z.string() })),
  /** What comes next. */
  note: z.string(),
})
export const GenerationStatus = z.object({
  status: z.string(),
  /** What it is doing, or the step at which it stopped. */
  step: z.string(),
  /** Why the assistant did not finish, as one of its error codes. */
  problem: ErrorCode.optional(),
  /** Epoch milliseconds, when a usage limit's reset time is known. */
  resumeAt: z.number().optional(),
  /** The name of the assistant that has this run. */
  assistant: z.string().optional(),
  proposal: Proposal.optional(),
  /** Whether a letter waits for the person's yes. */
  waiting: z.boolean().optional(),
})
export const GenerationRun = DocumentKey.extend({ runId: z.string().min(1).max(128) })
