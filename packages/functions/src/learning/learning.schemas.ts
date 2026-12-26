import { z } from 'zod'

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
