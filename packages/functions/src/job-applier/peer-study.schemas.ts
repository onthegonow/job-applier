import { z } from 'zod'
import { RuleSection } from '../learning/learning.schemas.js'

/** Examples a comparison needs, picked and read, before anything is learned from them. */
export const picksToLearn = 3
/** The most people one study keeps. */
export const maxPeers = 15

export const PeerStudyOrigin = z.enum(['tracker', 'page', 'onboarding', 'role', 'assistant'])
export const PeerStudyState = z.enum(['finding', 'reading', 'ready', 'needs_person', 'failed'])
export type PeerStudyState = z.infer<typeof PeerStudyState>
export const PeerLearnState = z.enum(['none', 'running', 'done', 'failed'])
export type PeerLearnState = z.infer<typeof PeerLearnState>
export const PeerVote = z.union([z.literal(-1), z.literal(0), z.literal(1)])
/** The assistant's comments on the examples. They are written once the reading is done. */
export const PeerCommentState = PeerLearnState

export const PeerExperience = z.object({
  title: z.string(),
  company: z.string(),
  dates: z.string(),
  location: z.string(),
  description: z.string(),
})
/** What a search result shows about a person. An empty text means that it was not shown. */
export const PeerFound = z.object({
  url: z.string(),
  name: z.string(),
  headline: z.string(),
  location: z.string(),
  company: z.string(),
  companySize: z.string(),
  industry: z.string(),
})
export type PeerFound = z.infer<typeof PeerFound>
/** Two facts beside the text. Null means that it was not seen. */
export const PeerExtras = z.object({
  featured: z.boolean().nullable().default(null),
  recommendations: z.number().nullable().default(null),
})
/** A profile as it was read. The person's own is kept in the same shape. */
export const PeerRead = PeerFound.extend({
  about: z.string(),
  experience: z.array(PeerExperience),
  skills: z.array(z.string()),
  education: z.array(z.string()),
  /** The parts that could not be read, such as "skills". */
  unreadable: z.array(z.string()),
  extras: PeerExtras,
})
export type PeerRead = z.infer<typeof PeerRead>
export const PeerProfile = PeerRead.extend({
  readState: z.enum(['found', 'read', 'unreadable']),
  /** The person's own vote and note. Their vote counts before the assistant's pick. */
  vote: PeerVote,
  note: z.string(),
  /** What the assistant would do with it, and why. Null until it has looked. */
  agentPick: z.union([z.literal(-1), z.literal(1)]).nullable(),
  agentComment: z.string(),
})
export type PeerProfile = z.infer<typeof PeerProfile>
/** What counts for an example: the person's vote or, without one, the assistant's pick. */
export const pickOf = ({ vote, agentPick }: Pick<PeerProfile, 'vote' | 'agentPick'>) =>
  vote || (agentPick ?? 0)

export const PeerStudy = z.object({
  id: z.string(),
  role: z.string(),
  industries: z.array(z.string()),
  size: z.literal('largest'),
  origin: PeerStudyOrigin,
  state: PeerStudyState,
  /** A short code for why it needs the person or failed, such as `assistant`. */
  problem: z.string().nullable(),
  counts: z.object({
    found: z.number(),
    read: z.number(),
    /** The person's own votes. */
    up: z.number(),
    down: z.number(),
    /** Read examples that a comparison uses: voted up or, without a vote, picked by the assistant. */
    picked: z.number(),
  }),
  commentState: PeerCommentState,
  /** A short code for why the comments stopped. */
  commentProblem: z.string().nullable(),
  /** The comparison with the person's own profile, résumé and job search. */
  learnState: PeerLearnState,
  /** At least three examples are picked and were read. */
  canLearn: z.boolean(),
  /** Résumé preferences that the rule check turned away. */
  refusedRules: z.number(),
  /** Epoch milliseconds. */
  createdAt: z.number(),
  updatedAt: z.number(),
})
export type PeerStudy = z.infer<typeof PeerStudy>

/** `profile` is about the whole profile, such as a missing Featured section. */
export const LinkedInSection = z.enum(['headline', 'about', 'experience', 'skills', 'profile'])
export type LinkedInSection = z.infer<typeof LinkedInSection>
/** `dismissed` is left only on résumé preferences from before. */
export const PeerSuggestionState = z.enum(['suggested', 'done', 'dismissed'])
export const PeerOptionKind = z
  .enum(['wording', 'action', 'keep', 'linkedin', 'resume'])
  .describe(
    '`wording`: complete words for that place, ready to paste. `action`: something to do there that is no text to paste. `keep`: leave it as it is, with an empty text. `linkedin` and `resume`: the two versions, each as it is written there, where the person’s profile and résumé contradict each other.',
  )
export const PeerOption = z.object({
  kind: PeerOptionKind,
  text: z.string().max(2600).describe('It can have several lines.'),
})
export type PeerOption = z.infer<typeof PeerOption>
/** The most options of one suggestion, with the one to leave it as it is. */
export const maxOptions = 4
export const PeerSource = z
  .enum(['resume', 'research', 'both', 'search', 'profile'])
  .describe(
    'Where it comes from. `resume`: the résumé says otherwise or more. `research`: the examples show it. `both`: these two. `search`: the person’s saved job search, such as the places they look in. `profile`: their LinkedIn profile itself, such as a skill that is there twice.',
  )
export type PeerSource = z.infer<typeof PeerSource>
/** What a recommendation for the LinkedIn profile says, from a comparison or from the main chat. */
export const PeerRecommendation = z.object({
  section: LinkedInSection.describe(
    '`profile` is the profile as a whole, such as its location, a Featured section or recommendations.',
  ),
  source: PeerSource,
  text: z.string().trim().min(1).max(300).describe('What to change and why.'),
  current: z
    .string()
    .max(2600)
    .nullable()
    .describe('What the profile says in that place now, quoted exactly, or null.'),
  options: z
    .array(PeerOption)
    .max(maxOptions)
    .describe('The answers to choose from. The app adds "Write your own" and, with room, `keep`.'),
  recommended: z
    .number()
    .int()
    .min(0)
    .max(maxOptions - 1)
    .nullable()
    .describe(
      'The place of the best option in `options`, counted from 0. Null when only the person can know, as with a contradiction that nothing decides.',
    ),
})
export type PeerRecommendation = z.infer<typeof PeerRecommendation>
/** The place of an option in `options`, or the person's own words. */
export const PeerChoice = z.union([
  z
    .number()
    .int()
    .min(0)
    .max(maxOptions - 1),
  z.literal('own'),
])
const suggestion = {
  id: z.string(),
  text: z.string(),
  /** How many of the picked examples show it. 0 when it is about no example. */
  support: z.number(),
  source: PeerSource,
  state: PeerSuggestionState,
}
export const PeerSuggestion = z.discriminatedUnion('target', [
  z.object({
    ...suggestion,
    target: z.literal('linkedin'),
    section: LinkedInSection,
    /** What the profile says there now. */
    current: z.string().nullable(),
    options: z.array(PeerOption),
    /** The place of the assistant's choice, or null when nothing decides it. */
    recommended: z.number().nullable(),
    /** The person's answer, or null. */
    choice: PeerChoice.nullable(),
    ownText: z.string(),
    ruleId: z.null(),
  }),
  z.object({
    ...suggestion,
    target: z.literal('resume'),
    section: RuleSection,
    /** The learned rule made from it, which the person switches on with their preferences. */
    ruleId: z.string().nullable(),
  }),
])
export type PeerSuggestion = z.infer<typeof PeerSuggestion>

/** Whether the person has answered it: chosen an option, written their own, or marked it done. */
export const isAnswered = (each: { choice: unknown; ownText: string; state: string }) =>
  each.state === 'done' || (each.choice === 'own' ? !!each.ownText.trim() : each.choice !== null)

export const PeerStudyDetail = z.object({
  study: PeerStudy,
  /** Picked, then undecided, then left out. In the order they were found within each. */
  profiles: z.array(PeerProfile),
  suggestions: z.array(PeerSuggestion),
  /** Whether the person's own LinkedIn profile was read. */
  ownProfile: z.boolean(),
  /**
   * What the work waits for now, or null: the one browser, the person to stop changing votes, or
   * the end of the assistant's usage limit.
   */
  waitsFor: z.enum(['browser', 'signIn', 'votes', 'limit']).nullable(),
})

export const ListPeerStudiesInput = z.object({})
export const PeerStudies = z.object({
  /** Newest first. */
  studies: z.array(PeerStudy),
})
export const StudyKey = z.object({
  studyId: z.string().min(1).max(100).describe('The study’s ID, as listPeerStudies gives it.'),
})
export const StartPeerStudyInput = z.object({
  role: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .describe(
      'The job title to find people for, such as "Registered Nurse": a role of the saved job search, or one the person named.',
    ),
  industries: z
    .array(z.string().trim().min(1).max(100))
    .max(6)
    .optional()
    .describe(
      'Industries to spread the people over, only when the person named them. Leave it out to use those of their tracked jobs and job search.',
    ),
  origin: PeerStudyOrigin.describe('Where it was started from. In a chat it is "assistant".'),
})
export const PeerStudyStarted = z.object({
  study: PeerStudy,
  /** False when this role’s unfinished study was opened instead, or when it needs the person. */
  started: z.boolean(),
})
export const VotePeerInput = StudyKey.extend({
  url: z.string().max(500).describe('The person’s profile link, as readPeerStudy gives it.'),
  vote: PeerVote.describe(
    '1 to use the profile as an example, -1 to leave it out, 0 to take the vote back, so that the assistant’s pick counts again.',
  ),
  note: z
    .string()
    .trim()
    .max(300)
    .optional()
    .describe(
      'What the person said they like or dislike about it, in their words. Leave it out to keep the saved note. An empty text removes it.',
    ),
})
export const PeerSuggestionDecision = z.object({
  id: z.string().min(1).max(100).describe('The suggestion’s ID, as readPeerStudy gives it.'),
  choice: PeerChoice.nullable()
    .optional()
    .describe(
      'What the person chose: the place of the option in `options`, counted from 0, or "own" for their own words in `ownText`. Null takes the answer back. Leave it out to keep it.',
    ),
  ownText: z
    .string()
    .max(2600)
    .optional()
    .describe('The person’s own words for that place, exactly as they gave them.'),
  done: z
    .boolean()
    .optional()
    .describe(
      'True only when the person said that they changed it on LinkedIn themselves, false to take that back.',
    ),
})
export const PlacePeerSuggestionsInput = StudyKey.extend({
  items: z
    .array(
      PeerRecommendation.extend({
        support: z
          .number()
          .int()
          .min(0)
          .max(maxPeers)
          .describe(
            'How many of the picked examples show it. At least 2 for the sources `research` and `both`, and 0 for the others.',
          ),
        replaces: z
          .string()
          .min(1)
          .max(100)
          .optional()
          .describe('The ID of a suggestion the person has not answered, which this one replaces.'),
      }),
    )
    .min(1)
    .max(30),
})
export const PlacedPeerSuggestions = z.object({
  /** One for each item, in the same order. */
  items: z.array(
    z.object({
      /** `unchanged`: it was there already. `refused`: nothing was saved for it, for `reason`. */
      outcome: z.enum(['added', 'replaced', 'unchanged', 'refused']),
      id: z.string().nullable(),
      reason: z.string().nullable(),
    }),
  ),
})
export const PeerStudyDeleted = z.object({ deleted: z.boolean() })

// The workflows. Their inputs and results are kept in the run history, so they never hold a
// profile, a name or a link.
export const StudyRolePeersInput = StudyKey
export const StudyRolePeersResult = z.object({
  /** `deleted` when the person deleted the study while it ran. */
  outcome: z.enum(['ready', 'needs_person', 'failed', 'deleted']),
})
export const CommentOnPeersInput = StudyKey
export const CommentOnPeersResult = z.object({ outcome: z.enum(['done', 'failed', 'deleted']) })
export const LearnFromPeersInput = StudyKey
export const LearnFromPeersResult = z.object({ outcome: z.enum(['done', 'failed', 'deleted']) })
export const SettlePeerStudyInput = StudyKey.extend({
  state: PeerStudyState,
  problem: z.string().max(100).nullable(),
})
/** How a text task about a study ended: the comments or the comparison. */
export const SettlePeerTaskInput = StudyKey.extend({
  problem: z.string().max(100).nullable(),
})
/** False when it was under way already, or when nothing is due or can start now. */
export const PeerWorkStarted = z.object({ started: z.boolean() })
/** False when the study is gone. The run then ends without saving anything. */
export const PeerStudyKept = z.object({ kept: z.boolean() })
