import { z } from 'zod'
import { JobKey, LetterRegion } from './letter.schemas.js'
import { AssessmentFinding, AssessmentView, Subject } from './assessment.schemas.js'
import { ErrorCode } from '../providers/contract.js'
import { RequirementQuote } from './requirement.schemas.js'

export const SectionKey = z.enum(['opening', 'primary', 'secondary', 'distinct', 'closing'])
export const Section = z.object({
  key: SectionKey,
  instruction: z.string().trim().min(1).max(900),
})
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
  /** The job whose finished letter a new one would adapt. */
  basedOn: z.string().optional(),
})
export const DocumentKey = OutlineKey.extend({
  document: z.enum(['letter', 'resume']),
})
export const ResumePlan = OutlineKey.extend({
  version: z.string(),
  contextHash: z.string(),
  runId: z.string().nullable(),
})
export const EditableField = z.object({ field: z.string(), text: z.string() })
const Status = AssessmentFinding.shape.status
/** What an edit does for the requirement it helps most, as `edit-impact.ts` works it out. */
export const EditImpact = z.object({
  level: z.enum(['high', 'medium', 'low']),
  requirementId: z.string(),
  before: Status,
  after: Status,
  /** False when it only adds evidence: nothing moved, or another edit is credited with the move. */
  moves: z.boolean(),
  /** How many other requirements it moves as well. Left out in older proposals. */
  more: z.number().int().nonnegative().optional(),
})
export type Impact = z.infer<typeof EditImpact>
const EditText = z.string().trim().min(1).max(4000)
const Reason = z.string().trim().min(1).max(600)
// Labels of the preferences that shaped a change. A bad list never fails the draft.
const Rules = z.array(z.string()).optional().catch(undefined)
const AdaptedFrom = z.object({ text: z.string(), from: z.string() })
/** `placeholder` and `example` are only in proposals from before the app asked questions. */
export const Changes = z
  .array(
    EditableField.extend({
      text: EditText,
      original: z.string().optional(),
      placeholder: z.string().trim().min(1).max(400).optional(),
      example: z.string().trim().min(1).max(600).optional(),
      /** Longer than an answer may be, for what the app adds on the page limit. */
      reason: z.string().trim().min(1).max(800).optional(),
      requirementIds: z.array(z.string().min(1)).max(100).optional(),
      rules: Rules,
      adds: z.enum(['evidence', 'wording']).optional(),
      /** Null for polish, which moves no requirement. Left out in older proposals. */
      impact: EditImpact.nullable().optional(),
      /** A shorter line without which the accepted suggestions would not fit the page limit. */
      forPage: z.boolean().optional(),
      /** The job whose résumé has exactly this line, approved by the person. */
      approvedFor: z.string().optional(),
      /** The approved line that this one is an adaptation of, and the job it is from. */
      adaptedFrom: AdaptedFrom.optional(),
    }),
  )
  .max(100)
/** A missing fact that would help. It says nothing about whether the person has it. */
export const ResumeQuestion = z.object({
  id: z.string(),
  question: z.string().trim().min(8).max(400),
  /** What an answer would do for the application. */
  helps: Reason,
  /** A guess at the best true answer, for the person to correct. Never a fact. Older proposals have none. */
  example: z.string().trim().min(1).max(600).optional(),
  requirementIds: z.array(z.string().min(1)).min(1).max(3),
  /** The line of the résumé where an answer would go, or beside which it would. */
  field: z.string(),
})
/** What the person reads first: one sentence each. */
const Overview = z.strictObject({
  issue: z.string().trim().min(1).max(300),
  fix: z.string().trim().min(1).max(300),
})
/** All that an assistant may answer for a résumé. Anything else is repaired. */
export const ResumeAnswer = z.strictObject({
  overview: Overview,
  questions: z
    .array(
      z.strictObject({
        ...ResumeQuestion.omit({ id: true }).shape,
        example: ResumeQuestion.shape.example.unwrap(),
      }),
    )
    .max(3),
  changes: z
    .array(
      z.strictObject({
        field: z.string(),
        text: EditText,
        reason: Reason,
        requirementIds: z.array(z.string().min(1)).max(100),
        adds: z.enum(['evidence', 'wording']),
        /** The ID of the approved line that it uses, word for word or adapted. */
        basedOn: z.string().optional(),
        rules: Rules,
      }),
    )
    .max(5),
})
/** How far the résumé shows each requirement without the edits, as the reviewer sees it. */
export const StatusBefore = z.array(
  z.strictObject({
    number: z.number().int().positive(),
    status: Status,
    /** Why it differs from the assessment that was supplied. */
    reason: z.string().max(1200).optional(),
  }),
)
export const GenerationKey = DocumentKey.extend({
  version: z.string(),
  contextHash: z.string(),
})
export const StartGeneration = GenerationKey.extend({ replace: z.boolean() })
/** Wording the person accepted, wrote or kept in another résumé or letter. */
export const ApprovedLine = z.object({
  id: z.string(),
  text: z.string(),
  /** The only fields it may go to: a bullet stays under its employer and role. Empty for a letter. */
  fields: z.array(z.string()),
  /** What it showed there, in the words of those postings. */
  requirements: z.array(z.string()),
  /** The ranks of the requirements here that are the same ones, as the assistant judged before. */
  ranks: z.array(z.number()),
  /** The ranks of those that only share a part with what it showed, and that part. */
  overlaps: z.array(z.object({ rank: z.number(), part: z.string() })).optional(),
  /** The ranks of the requirements here that the person said it does not show. */
  notFor: z.array(z.number()).optional(),
  /** The job whose résumé or letter it stands in. */
  from: z.string(),
  /** In how many jobs it was approved word for word, and how and when the last time. */
  approvedIn: z.number().optional(),
  approval: z.string().optional(),
  /** The paragraph it stood in then, where that is short and says more. */
  context: z.string().optional(),
})
/** A finished letter for another job, and that job. */
export const BaseLetter = z.object({ text: z.string(), from: z.string() })
/** What the writer decided before writing a letter: the requirements it is built around, and how. */
export const LetterFocus = z.object({
  ranks: z.array(z.number().int().positive()).min(1).max(2),
  angle: z.string().trim().min(1).max(600),
  why: z.string().trim().min(1).max(600),
})
/** How a résumé fits its page limit, as `resumeFit` measures it. */
export const PageFit = z.object({
  /** Printed lines that are still free. Below zero, those that are too many. */
  linesLeft: z.number().int(),
  /** Text that would be cut off at another edge than the end of the page. */
  cutOff: z.string().optional(),
  /** The printed lines that each field takes, and the characters on the last of them. */
  fields: z.array(z.object({ field: z.string(), lines: z.number(), lastLine: z.number() })),
})
/** The same with the changes of a draft, all of them and without those that save a line. */
export const DraftFit = PageFit.extend({ linesLeftWithoutTrims: z.number().int() })
/** A whole résumé that approved lines stood in, as it was saved then, and the ids of those lines. */
export const LookedUpResume = z.object({
  lines: z.array(z.string()),
  from: z.string(),
  approval: z.string(),
  text: z.string(),
})
/** What the writer answers instead of a draft when it has to see such a résumé first. */
export const LookUp = z.strictObject({ lookUp: z.array(z.string()).min(1).max(2) })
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
  /** Only when the company did not post the job for itself: who it is with, as the writer is told. */
  postedFor: z.string().optional(),
  /** For a letter: the earlier one that it adapts. */
  baseLetter: BaseLetter.optional(),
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
  /** One for a résumé set up by hand. Else only when the person stated a length. */
  maxPages: z.number().optional(),
  /** How the résumé fits that now. */
  page: PageFit.optional(),
  /** The saved assessment, by rank, when it judged exactly this résumé and these requirements. */
  assessment: z.array(AssessmentFinding).optional(),
  /** The requirements about which the person answered no for this job. */
  declined: z.array(z.string()).optional(),
  /** The editable fields whose wording the person accepted, wrote or kept for this job. */
  settled: z.array(z.string()).optional(),
  /** What to use before anything new is written, the closest first. */
  approvedLines: z.array(ApprovedLine).optional(),
  /** How many more there are that the prompt has no room for. */
  approvedLinesLeft: z.number().optional(),
  /** Only after the writer asked. Empty when none is saved any more. It asks once at most. */
  lookedUp: z.array(LookedUpResume).optional(),
})
export const Written = DocumentContext.extend({
  text: z.string().min(1).max(50000),
  changes: Changes,
  focus: LetterFocus.optional(),
  overview: Overview.optional(),
  questions: z.array(ResumeQuestion.omit({ id: true })).optional(),
  /** How it fits the page limit with all changes accepted. */
  draftPage: DraftFit.optional(),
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
  /** For a letter: the story it tells, and the job whose letter it adapts. */
  focus: LetterFocus.optional(),
  basedOn: z.string().optional(),
  source: z.string(),
  text: z.string(),
  changes: Changes,
  critique: Critique,
  validation: Verification,
  eligible: z.boolean(),
  /** For a résumé, but not in older proposals. Some of those have it as one text. */
  overview: z
    .union([Overview.extend({ fix: z.string().trim().min(1).max(500) }), z.string()])
    .optional(),
  questions: z.array(ResumeQuestion).optional(),
  /** For a letter: its sentences that are approved ones, and the job each is from. */
  reused: z.array(z.object({ text: z.string(), from: z.string() })).optional(),
  /** For a letter: its sentences that adapt an approved one, and the job that one is from. */
  adapted: z
    .array(
      z.object({
        text: z.string(),
        from: z.string(),
        /** The approved sentence itself. */
        earlier: z.string().optional(),
      }),
    )
    .optional(),
  /** The saved letter's version, when it has exactly this text. */
  appliedVersion: z.string().optional(),
})
const Assistant = z.object({ provider: z.string() })
const AssistantTask = z.object({ taskId: z.string(), provider: z.string() })
export const AskedAssessment = Subject.extend({ revision: z.string() })
/** One of three: `findings` that are current, one that is `asked` for already, or a `review` to ask for. */
export const ResumeCoverage = z.object({
  findings: z.array(AssessmentFinding).optional(),
  asked: AskedAssessment.optional(),
  review: AssessmentView.optional(),
  /** Marks the saved assessment that `review` may replace. */
  seen: z.string().optional(),
})
export const ApprovedLines = z.object({ lines: z.array(ApprovedLine), left: z.number() })
export const AssessmentAnswered = z.object({ over: z.boolean() })
export const CoverageRequest = Assistant.extend({ review: AssessmentView })
export const CoverageAnswer = z.object({
  review: AssessmentView,
  seen: z.string().optional(),
  task: AssistantTask,
})
export const CoverageFindings = z.object({ findings: z.array(AssessmentFinding) })
export const DraftRequest = Assistant.extend({ data: DocumentContext })
export const DraftAnswer = z.object({
  data: DocumentContext,
  task: AssistantTask,
})
export const ResumesAsked = z.object({ asked: z.boolean(), resumes: z.array(LookedUpResume) })
export const ReviewRequest = Assistant.extend({ data: Written })
export const ReviewAnswer = z.object({ data: Written, task: AssistantTask })
export const MeasureRequest = z.object({ data: DocumentContext, changes: Changes })
export const ReviewedDocument = z.object({ data: Written, result: Proposal })
export const PlacedLetter = z.object({ state: z.enum(['saved', 'suggested', 'rejected']) })
export const DecideProposal = z.object({
  jobId: JobKey.shape.id.describe('The job the résumé is for.'),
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
      'Only for an older résumé proposal whose changes have a `placeholder`, when the person does not want to give those details: the text is accepted without the [[prompts]].',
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
/** What the person answered to a question about their résumé. */
export const SavedAnswer = z.object({
  runId: z.string(),
  question: z.string(),
  asked: z.string(),
  kind: z.enum(['fact', 'no']),
  /** Empty for a no. */
  text: z.string(),
})
export const AnswerQuestion = z.object({
  jobId: JobKey.shape.id.describe('The job the résumé is for.'),
  runId: z.string().min(1).max(128).describe('The generation that asked the question.'),
  question: z
    .string()
    .min(1)
    .max(40)
    .describe('The `id` of the question in `proposal.questions`, such as q1.'),
  kind: z
    .enum(['fact', 'no', 'clear'])
    .describe(
      '`fact` with their answer in `text`. `no` when they have nothing to add: this job never claims it or asks again. `clear` takes an earlier answer back.',
    ),
  text: z
    .string()
    .trim()
    .max(2000)
    .optional()
    .describe('For `fact`: what the person said, in their own words, with nothing added.'),
})
export const SavedAnswers = z.object({ answers: z.array(SavedAnswer) })
export const GenerationStatus = z.object({
  /** The run that does the work now. It is another one when restarts cut off the one asked about. */
  runId: z.string(),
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
  /** For a résumé: every answer the person gave to its questions for this job, earlier runs too. */
  answers: z.array(SavedAnswer).optional(),
  /** For a résumé: the fields of the changes whose line was rewritten since. Nobody is asked about them. */
  outdated: z.array(z.string()).optional(),
  /** For a letter: whether changes that it suggests to the saved one wait for the person. */
  waiting: z.boolean().optional(),
})
export const GenerationRun = DocumentKey.extend({
  runId: z.string().min(1).max(128),
})
