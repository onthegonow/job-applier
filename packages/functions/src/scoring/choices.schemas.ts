import { z } from 'zod'
import { Factor } from '../job-applier/search-priorities.schemas.js'

export const ChoiceReading = z.object({
  /**
   * `read`: the line shows why. `refused`: the person said that this is not why. `waiting`: they
   * said why themselves, and it is read again. `skipped`: there was nothing to learn from it.
   */
  state: z.enum(['read', 'refused', 'waiting', 'skipped']),
  despite: z.array(Factor),
  /** What made up for it, in a few words each. */
  because: z.array(z.string()),
  /** What the person said was the reason. */
  corrected: z.object({ factors: z.array(Factor), note: z.string() }).nullable(),
})
export type ChoiceReading = z.infer<typeof ChoiceReading>

/** What the app took from a job that the person starred or applied to. */
export const ChoiceView = z.object({
  ...{ choiceId: z.number(), applied: z.boolean() },
  ...ChoiceReading.omit({ state: true }).shape,
  state: z.enum(['read', 'refused', 'waiting']),
  /** The sentences that rest on it, and whether each counts now. */
  sentences: z.array(z.object({ ruleId: z.string(), text: z.string(), on: z.boolean() })),
})
export type ChoiceView = z.infer<typeof ChoiceView>

export const CorrectChoiceInput = z.object({
  choiceId: z.number().int(),
  /** The reasons as the person gives them. Empty, it only takes back what was learned. */
  factors: z.array(Factor).max(6),
  note: z.string().max(300),
})
export const ChoiceCorrected = z.object({ state: ChoiceReading.shape.state })

/** Without a rule, any of them may have changed. */
export const ChangedRule = z.object({ ruleId: z.string().optional() })
export const ChoicesInput = z.object({})
export const ChoiceMark = z.object({
  mark: z.string(),
  /** How often to wait at most: a workflow can only repeat over a list. */
  rounds: z.array(z.number()),
})
export const StartReadingsInput = z.object({
  /** Also read again what failed before. */
  again: z.boolean().optional(),
})
export const ReadingsStarted = z.object({ started: z.number() })
export const ChoiceKey = z.object({
  choiceId: z.number(),
  /** What is read. A correction makes it another one, and an older answer then counts for nothing. */
  mark: z.string(),
})
export const StartReadingInput = ChoiceKey.extend({ provider: z.string() })
export const SaveReadingInput = ChoiceKey.extend({
  task: z.object({ taskId: z.string(), provider: z.string() }),
})
export const ReadingSaved = z.object({ sentences: z.number(), refused: z.number() })

export const ReadingAnswer = z.object({
  despite: z.array(Factor).max(3),
  because: z.array(z.string().max(80)).max(3),
  sentences: z
    .array(
      z.object({
        factor: Factor,
        text: z.string().max(400),
        /** The numbers of the earlier choices that go against it. */
        against: z.array(z.number()).max(40),
      }),
    )
    .max(2),
  /** The labels of the sentences that are there already and say the same. */
  same: z.array(z.string()).max(12),
})
