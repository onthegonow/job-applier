import { z } from 'zod'
import { Subject } from '../job-applier/assessment.schemas.js'
import { Factor } from '../job-applier/search-priorities.schemas.js'

import { JobId } from '../schemas/applications/application-cli.schemas.js'
import { StartedTextTask } from '../schemas/assistant/text-task.schemas.js'

/** The main résumé that a job's copy comes from. */
export const Resume = z.enum(['us', 'eu', 'eu-enterprise'])
export const LearningSection = z.enum(['headline', 'summary', 'bullet'])
/** Why a suggestion was rejected, chosen in its reply box. */
export const RejectReason = z.enum(['wording', 'untrue', 'irrelevant', 'length'])

/** What the editor knows about a click, beyond the field it changed. */
export const DecisionDetails = z.object({
  action: z.enum(['accept', 'reject']).optional(),
  /** How many suggestions the same click decided. */
  batch: z.number().int().min(1).max(100).optional(),
  opened: z.boolean().optional(),
  reason: RejectReason.optional(),
})

/** One save of the résumé editor that has already succeeded. */
export const SavedEdit = z.object({
  jobId: z.string().optional(),
  region: Resume,
  atMs: z.number(),
  changes: z.record(z.string(), z.array(z.string())),
  decisions: z.array(
    DecisionDetails.extend({ field: z.string(), run: z.string(), reopen: z.boolean().optional() }),
  ),
})
export const RecordedEdit = z.object({ events: z.number() })

export const LinesOfJob = z.object({ jobId: z.string() })
/** `mark` is another one after each decision, edit or check of the job's résumé. */
export const LineMark = z.object({ mark: z.string() })
export const LineRounds = LineMark.extend({ rounds: z.array(z.number()) })
export const SaveLinesInput = LinesOfJob.extend(LineMark.shape)
/** The sorting of approved messages. Its task is null when all are sorted. */
export const MessageSort = z.object({ task: StartedTextTask.nullable() })
export const MessageSortAnswer = z.object({ task: StartedTextTask })
export const MessagesSorted = z.object({ sorted: z.number() })
/** A note that the person sent on LinkedIn by hand, outside the app. */
export const SentNote = z.object({
  name: z.string().trim().min(1).max(200).describe('The full name of the person it went to.'),
  profile: z
    .string()
    .regex(/^https:\/\/(?:[a-z]+\.)?linkedin\.com\/in\/[\w%.-]+\/?$/i)
    .optional()
    .describe(
      'Their own LinkedIn address, https://www.linkedin.com/in/…/. Leave it out if unknown.',
    ),
  title: z.string().trim().max(200).describe('Their exact title when it was sent.'),
  company: z.string().trim().min(1).max(200).describe('The employer the note was about.'),
  jobId: JobId.optional().describe(
    'The job in the app it was for. Leave it out when there is none.',
  ),
  jobTitle: z.string().trim().min(1).max(200).describe('The title of the job, as text.'),
  text: z.string().trim().min(1).max(6000).describe('The note exactly as it was sent.'),
  sentOn: z
    .string()
    .refine((value) => Number.isFinite(Date.parse(value)))
    .describe('The day it was sent, as an ISO date.'),
  approximate: z.boolean().optional().describe('True when that day is only about right.'),
  outcome: z
    .enum(['pending', 'accepted', 'replied'])
    .describe('`pending` while the invitation is open, `accepted`, or `replied`.'),
})
export const SentNoteKept = z.object({
  added: z.boolean().describe('False when this text to this person was there already.'),
  marked: z.number().describe('How many leads of the app now show the note as sent.'),
})
/** Not `saved` when the person went on editing. `mark` is the newest one. */
export const LinesSaved = LineMark.extend({ saved: z.boolean() })

export const RecoverDecisionsInput = z.object({ write: z.boolean().optional() })
/** Counts only. Nothing a person wrote is printed. */
export const RecoveredDecisions = z.object({
  written: z.boolean(),
  runs: z.number(),
  unreadable: z.number(),
  suggestions: z.number(),
  accepted: z.number(),
  rejected: z.number(),
  unknown: z.number(),
  undecided: z.number(),
})

/** One of the person's role types, or `other`. */
export const TitleGroup = z.string().max(100)
export const RuleKind = z.enum(['keep', 'change', 'style'])
export const RuleSection = z.enum([...LearningSection.options, 'any'])
export const Rule = z.object({
  ruleId: z.string(),
  /** The main résumé it is for. Without it, `personGroup` and `factor` it is a pattern. */
  resume: Resume.nullable(),
  /** The kind of person, for a rule about the first messages to them. */
  personGroup: z.string().nullable(),
  /** The factor of the scores that a sentence learned from the person's choices is about. */
  factor: Factor.nullable(),
  /** The only track such a sentence is for. Null is every track. */
  trackId: z.string().nullable(),
  text: z.string(),
  kind: RuleKind,
  section: RuleSection,
  titleGroup: TitleGroup.nullable(),
  status: z.enum(['suggested', 'on', 'off']),
  /**
   * `peers`: suggested by Analyze LI Profile, from profiles the person voted up. `choice`: from a
   * job they starred, applied to or found not a fit.
   */
  origin: z.enum(['learned', 'starter', 'typed', 'peers', 'choice']),
  contested: z.boolean(),
})
export const RuleView = Rule.extend({
  /** Not used for 90 days or 20 jobs. It stays on until the person decides. */
  stale: z.boolean(),
  lastUsedMs: z.number().nullable(),
  accepted: z.number(),
  decided: z.number(),
  support: z.array(z.object({ jobId: z.string().nullable(), decisions: z.number() })),
  /**
   * For a sentence about the scores that is on: the average place of the jobs the person chose, with
   * it and without it.
   */
  effect: z.object({ jobs: z.number(), now: z.number(), without: z.number() }).nullable(),
  /** The approved messages behind a rule about messages. */
  messages: z.array(z.object({ approvalId: z.number(), name: z.string() })),
  /** The résumé rules behind a pattern. */
  basedOn: z.array(z.string()),
})
/** How suggestions for one main résumé ended, with or without learned rules in force. */
export const RuleCounts = z.object({
  resume: Resume,
  learned: z.boolean(),
  jobs: z.number(),
  kept: z.number(),
  reworded: z.number(),
  reverted: z.number(),
  pending: z.number(),
})
export const RulesView = z.object({
  counts: z.array(RuleCounts),
  enabled: z.boolean(),
  resumes: z.array(Resume),
  /** Every kind of person with approved messages or rules. */
  people: z.array(z.string()),
  limit: z.number(),
  rules: z.array(RuleView),
})
export const RuleKey = z.object({ ruleId: z.string().min(1).max(100) })
export const SaveRuleInput = Rule.pick({
  resume: true,
  kind: true,
  section: true,
  titleGroup: true,
}).extend({ ruleId: z.string().max(100).optional(), text: z.string().max(400) })
export const SwitchRuleInput = RuleKey.extend({ on: z.boolean() })
export const RuleSettings = z.object({ enabled: z.boolean() })
/** `problem` says why nothing was changed. */
export const RuleSaved = z.object({
  problem: z
    .enum(['length', 'number', 'employer', 'title', 'name', 'quote', 'full', 'missing'])
    .nullable(),
})
export const RunRulesInput = z.object({ runId: z.string().min(1).max(128) })
export const RunRules = z.object({
  baseline: z.boolean(),
  fields: z.record(z.string(), z.array(z.string())),
})

export const NoInput = z.object({})

/** What rules are suggested for: one main résumé, or the messages to one kind of person. */
export const SuggestRulesInput = Rule.pick({ resume: true, personGroup: true })
/** Counts and a position only. The decisions and messages themselves stay in their tables. */
export const RuleEvidence = z.object({
  ready: z.boolean(),
  /** Customized résumés for the role type that has the most, or approved messages. */
  examples: z.number(),
  decisions: z.number(),
  upTo: z.number(),
  /** Another one after new evidence that has settled. Empty while there is not enough. */
  mark: z.string(),
})
export const StartRulesInput = SuggestRulesInput.extend({ upTo: z.number() })
export const SaveRulesInput = StartRulesInput.extend({ taskId: z.string(), provider: z.string() })
export const SavedRules = z.object({
  suggested: z.number(),
  refused: z.number(),
})
/** With the mark of the evidence it looked at. Runs from before it looked by itself have none. */
export const SuggestedRules = SavedRules.extend({ mark: z.string().optional() })
export const SuggestRulesStatus = z.object({
  state: z.enum(['none', 'running', 'done', 'failed']),
  examples: z.number(),
  needed: z.number(),
  ready: z.boolean(),
  suggested: z.number(),
  refused: z.number(),
})

export const RequirementLinesInput = z.object({
  jobId: Subject.shape.jobId,
  document: z.enum(['resume', 'letter', 'message']),
})
/** What only an approved message has. */
export const MessageAbout = z.object({
  /** `approved` when it did not go out, as far as the app knows. */
  outcome: z.enum(['approved', 'sent', 'accepted', 'replied']),
  /** What the assistant had drafted, when the person changed it. */
  draft: z.string().nullable(),
  /** The sentences that are true of the one it went to only. */
  specific: z.array(z.string()),
})
const RequirementText = z.object({ id: z.string(), text: z.string() })
/** What one call compares: each requirement of the job with each earlier one. Empty when nothing is left. */
export const Comparison = z.object({
  requirements: z.array(RequirementText),
  earlier: z.array(RequirementText),
})
const Relation = z.enum(['same', 'overlapping'])
/** All that an assistant may answer. `comparisonAnswer` checks the IDs as well. */
export const ComparisonAnswer = z.object({
  matches: z
    .array(
      z.object({
        requirement: z.string(),
        earlier: z.string(),
        relation: Relation,
        /** What both ask for, when that is not all of it. */
        part: z.string().trim().max(200),
        reason: z.string().trim().min(1).max(300),
      }),
    )
    .max(2000),
})
export const ComparisonJob = z.object({ jobId: z.string().regex(/^\d{1,24}$/) })
export const StartComparisonInput = z.object({ question: Comparison, provider: z.string() })
export const SaveComparisonInput = z.object({ question: Comparison, task: StartedTextTask })
/** How many pairs were found to match. */
export const ComparisonSaved = z.object({ found: z.number() })
export const ComparisonView = z.object({
  jobId: z.string(),
  /** `none` is something to compare that nobody asked about yet. `working` waits for the assistant. */
  state: z.enum(['none', 'working', 'done', 'failed']),
  /** How many requirements of the job still have to be compared with something. */
  open: z.number(),
  /** Why it failed, for a person to read. */
  problem: z.string().nullable(),
})
export const ComparisonStarted = z.object({
  /** False when nothing is left to compare, or it is being compared. */
  started: z.boolean(),
  comparison: ComparisonView,
})

/** One job that a line was approved in. Its exports and the application are one use of the line. */
export const LineUse = z.object({
  job: z.object({ id: z.string(), name: z.string() }),
  region: z.enum(['us', 'eu']),
  /** The newest first. `earlier` is from before the app kept how, and says nothing about where. */
  approvals: z.array(
    z.object({
      id: z.number(),
      how: z.enum(['accepted', 'written', 'completed', 'exported', 'submitted', 'sent', 'earlier']),
      atMs: z.number().nullable(),
    }),
  ),
  /** What it says there, when that is another wording that one of the two was adapted from. */
  adapted: z.string().nullable(),
})
export const ApprovedLineInput = z.object({
  approvalId: z.number().int().describe('From `approvals` in readRequirementLines.'),
  whole: z.boolean().optional().describe('Also the whole document as it was then.'),
})
export const ApprovedLineView = z.object({
  text: z.string(),
  place: z.string(),
  field: z.string(),
  document: z.enum(['resume', 'letter', 'message']),
  region: z.enum(['us', 'eu']),
  job: LineUse.shape.job,
  message: MessageAbout.optional(),
  how: LineUse.shape.approvals.element.shape.how,
  atMs: z.number().nullable(),
  /** The paragraph or résumé section it stood in. Null when the version is not known. */
  around: z.string().nullable(),
  requirements: z.array(z.object({ text: z.string(), status: z.enum(['covered', 'partial']) })),
  posting: z.string().nullable(),
  uses: z.array(LineUse),
  content: z.string().nullable().optional(),
})

/** One requirement with one approved line that shows it. A requirement without any has a row too. */
export const RequirementLines = z.object({
  /** Whether the assistant has compared this job’s requirements. Until then only exact matches show. */
  comparison: z.enum(['done', 'pending', 'failed']),
  rows: z.array(
    z.object({
      requirementId: z.string(),
      requirement: z.string(),
      /** Its place among this job's requirements. Null for one that only other jobs have. */
      number: z.number().nullable(),
      /** Empty when no line shows it yet. */
      text: z.string(),
      /** The employer and role a bullet stands under. */
      place: z.string(),
      /** Where it was approved, the newest first, then where an adapted wording was. */
      uses: z.array(LineUse),
      /** For a résumé: the fields it may replace in this job's résumé, on each side. */
      fields: z.object({ us: z.array(z.string()).optional(), eu: z.array(z.string()).optional() }),
      /** For a letter: the employer it is about, so that no other one gets it. */
      names: z.string().nullable(),
      status: z.enum(['covered', 'partial', 'similar', 'none']),
      /** What it was matched to, when that is another requirement. */
      similar: z.string().nullable(),
      /** What the assistant said of the two then. */
      judged: z.object({ relation: Relation, part: z.string(), reason: z.string() }).nullable(),
      /** For a message, where the requirement is its kind of role and kind of person. */
      message: MessageAbout.optional(),
    }),
  ),
})
export const RemoveMatchInput = z.object({
  text: z.string().trim().min(1).max(12_000),
  requirementId: z.string().min(1).max(200),
  requirement: z.string().min(1).max(4000),
  /** False takes the removal back. */
  removed: z.boolean(),
})

// For the editor, which has no schema library of its own.
export type Reason = z.infer<typeof RejectReason>
export type Decision = z.infer<typeof DecisionDetails>
