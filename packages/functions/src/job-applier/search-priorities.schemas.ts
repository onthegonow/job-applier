import { z } from 'zod'
import { Staying } from '../scoring/staying.schemas.js'
import { TrackAnswer } from '../scoring/tracks.schemas.js'

/** The sixth came later: it counts only for a person who gives it a number. */
export const factors = [
  ...(['location', 'role', 'experienceFit', 'salary', 'industry', 'stayingPower'] as const),
] as const
export const Factor = z.enum(factors)
export type Factor = z.infer<typeof Factor>

const byFactor = <T extends z.ZodType>(value: T) =>
  z.object({
    ...{ location: value, role: value, experienceFit: value, salary: value, industry: value },
    stayingPower: value,
  })

/** How much each factor counts, next to the others. They add up to any sum. */
export const maxWeight = 1000
const Weight = z.number().min(0).max(maxWeight)
export const Weights = byFactor(Weight).extend({ stayingPower: Weight.default(0) })
export type Weights = z.infer<typeof Weights>

export const Ranking = z.object({
  /** Most important first. Factors in one group are tied. */
  order: z.array(z.array(Factor).min(1)).min(1).max(factors.length),
  doesNotMatter: z.array(Factor).max(factors.length - 1),
})
export type Ranking = z.infer<typeof Ranking>

export const Preferences = byFactor(z.string().max(1000)).partial()
export type Preferences = z.infer<typeof Preferences>

export const SaveSearchPrioritiesInput = z
  .object({
    ranking: Ranking.shape.order
      .optional()
      .describe(
        'The person’s order, most important first. Each item is a list, with more than one factor in it when they are tied: [["role"],["location","salary"],["experienceFit"],["industry"]]. Leave out every factor that is in `doesNotMatter`.',
      ),
    doesNotMatter: Ranking.shape.doesNotMatter
      .optional()
      .describe(
        'With a ranking: the factors that do not matter to the person, which are then not in `ranking`. They weigh 0.',
      ),
    weights: Weights.extend({ stayingPower: Weight.optional() })
      .optional()
      .describe(
        'Instead of a ranking, only when the person gave numbers themselves. They are kept as given and need not add up to 100: what counts is how large each is next to the others. 0 is a factor that does not matter. Without `stayingPower`, that one keeps the number it has.',
      ),
    preferences: Preferences.optional().describe(
      'What the person said about a factor, in short words, such as salary "At least 90,000 USD a year" or industry "Prefers health care, avoids gambling". The ones of other factors stay, and an empty text removes one. With a saved ranking it can be given alone.',
    ),
    updatedAt: z
      .number()
      .optional()
      .describe(
        'The `updatedAt` of the priorities this replaces. When they were changed meanwhile, nothing is saved.',
      ),
    skip: z
      .literal(true)
      .optional()
      .describe(
        'Alone, when the person does not want to rank them. They are not asked again. A ranking that is already saved stays.',
      ),
  })
  .describe(
    `Give either \`ranking\` or \`weights\`, or \`preferences\` alone once one of them is saved, or only \`skip\`. With a ranking, name each of these factors (${factors.join(', ')}) exactly once: in \`ranking\`, or in \`doesNotMatter\` instead. Only \`stayingPower\` may be left out, and then it keeps the number it has.`,
  )

export const SearchPrioritiesInput = z.object({})
export const SearchPriorities = z.object({
  saved: z.boolean(),
  /** They were asked and did not want to rank. They can still do it at any time. */
  skipped: z.boolean(),
  /** Null until the person ranked the factors. Then nothing is weighted. */
  weights: Weights.nullable(),
  /** Null when the person gave weights themselves. */
  ranking: Ranking.nullable(),
  preferences: Preferences,
  savedAt: z.number().nullable(),
  updatedAt: z.number().nullable(),
  /** How many jobs have a score by factor, and how many wait for one. */
  jobs: z.object({ scored: z.number(), waiting: z.number() }),
})

const FactorScore = z.object({
  /** 0 to 100. Null when it is unknown: it then counts for nothing. */
  score: z.number().int().min(0).max(100).nullable(),
  reason: z.string().max(400),
})
const Scores = byFactor(FactorScore)
export const FactorScores = Scores.extend({
  // Scores from before this factor was judged.
  stayingPower: FactorScore.default({ score: null, reason: '' }),
})
export type FactorScores = z.infer<typeof FactorScores>

const extra = {
  /** How often the work is on site, in the words of the posting. */
  onsite: z.string().max(200).nullable().optional(),
  /** The industry of the person's list that the employer is in, for the résumé to start from. */
  industryTarget: z.string().max(100).nullable().optional(),
  track: TrackAnswer.optional(),
}
/** What a sentence learned from the person's choices makes of its factor for one job. */
export const Verdict = z.object({
  /** The wording it was judged by. */
  mark: z.string(),
  /** Null when the sentence is not about a job like this. */
  score: z.number().int().min(0).max(100).nullable(),
  reason: z.string().max(400),
})
/**
 * As the assistant gave them. What the person had none of then is left out, and `staying` of a job
 * that was judged before the app asked for it.
 */
export const JudgedScores = FactorScores.extend({
  ...extra,
  staying: Staying.optional(),
  /** By rule. The factors above are without them, so a sentence can be taken out again. */
  verdicts: z.record(z.string(), Verdict).optional(),
})

/**
 * Why a total changed: new facts about the job, the track the person put it in, their tracks, what
 * they said they want, their résumé, their weights, their order of roles, or a sentence learned
 * from their choices.
 */
export const changeCauses = [
  'facts',
  'moved',
  'tracks',
  'wants',
  'resume',
  'weights',
  'order',
  'choice',
] as const
export type ChangeCause = (typeof changeCauses)[number]
const points = z.number().nullable()
export const ScoreChange = z.object({
  /** The total before it. */
  before: z.number(),
  causes: z.array(z.enum(changeCauses)),
  /** Empty when no factor moved, only what each counts. */
  factors: z.array(z.object({ factor: Factor, before: points, after: points })),
  atMs: z.number(),
})
export type ScoreChange = z.infer<typeof ScoreChange>

export const Triage = z.object({
  /** The factors by their weights, 0 to 100. Null when no factor that counts is known. */
  total: z.number().nullable(),
  /** The person’s order of roles is in the score of that factor. */
  factors: FactorScores,
  /** The factors that the total leaves out because nothing is known about them. */
  unknown: z.array(Factor),
  /** What the score of its staying power rests on. It counts less when that is little. */
  staying: Staying.optional(),
  onsite: z.string().nullable(),
  /** The sentences learned from their choices that are in these scores. */
  learned: z.array(z.object({ ruleId: z.string(), factor: Factor, text: z.string() })),
  /** What last changed the total, for a week. */
  change: ScoreChange.optional(),
})

/** One for every sentence and job. `id` is the label that the question gave the sentence. */
const SentenceScores = z
  .array(
    z.object({
      ...{ id: z.string(), covers: z.boolean() },
      score: z.number().int().min(0).max(100).nullable(),
      reason: z.string().max(400),
    }),
  )
  .max(12)
const FullScores = Scores.extend({
  ...extra,
  ...{ staying: Staying, jobId: z.string(), sentences: SentenceScores.optional() },
})
/** The answer for jobs that have their scores and were only asked about new sentences. */
export const SentencesAnswer = z.object({
  jobs: z.array(z.object({ jobId: z.string(), sentences: SentenceScores })).max(20),
})
export const JobScoresAnswer = z.object({ jobs: z.array(FullScores).max(20) })
export const AnyScoresAnswer = z.union([JobScoresAnswer, SentencesAnswer])

export const StartJobScoringInput = z.object({
  /** Also ask again for jobs whose run failed. */
  again: z.boolean().optional(),
})
export const SearchMark = z.object({
  mark: z.string(),
  /** How often to wait at most: a workflow can only repeat over a list. */
  rounds: z.array(z.number()),
})
export const JobScoringStarted = z.object({ started: z.number() })
export const JobBatchInput = z.object({ batch: z.string() })
export const StartJobScoresInput = JobBatchInput.extend({ provider: z.string() })
export const SaveJobScoresInput = JobBatchInput.extend({
  task: z.object({ taskId: z.string(), provider: z.string() }),
})
export const JobScoresSaved = z.object({ saved: z.number(), missing: z.number() })
