import { z } from 'zod'
import { RuleSection } from '../learning/learning.schemas.js'

/** Examples a study needs, voted up and read, before anything is learned from them. */
export const picksToLearn = 3
/** The most people one study keeps. */
export const maxPeers = 15

export const PeerStudyOrigin = z.enum(['tracker', 'page', 'onboarding', 'role', 'assistant'])
export const PeerStudyState = z.enum(['finding', 'reading', 'ready', 'needs_person', 'failed'])
export type PeerStudyState = z.infer<typeof PeerStudyState>
export const PeerLearnState = z.enum(['none', 'running', 'done', 'failed'])
export type PeerLearnState = z.infer<typeof PeerLearnState>
export const PeerVote = z.union([z.literal(-1), z.literal(0), z.literal(1)])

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
  vote: PeerVote,
  note: z.string(),
})
export type PeerProfile = z.infer<typeof PeerProfile>

export const PeerStudy = z.object({
  id: z.string(),
  role: z.string(),
  industries: z.array(z.string()),
  size: z.literal('largest'),
  origin: PeerStudyOrigin,
  state: PeerStudyState,
  /** A short code for why it needs the person or failed, such as `assistant`. */
  problem: z.string().nullable(),
  counts: z.object({ found: z.number(), read: z.number(), up: z.number(), down: z.number() }),
  learnState: PeerLearnState,
  /** At least three examples are voted up and were read. */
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
export const PeerSuggestionState = z.enum(['suggested', 'done', 'dismissed'])
const suggestion = {
  id: z.string(),
  text: z.string(),
  /**
   * How many of the voted-up examples show it. 0 when it is about no example: the person's own
   * LinkedIn profile and résumé disagree.
   */
  support: z.number(),
  state: PeerSuggestionState,
}
export const PeerSuggestion = z.discriminatedUnion('target', [
  z.object({
    ...suggestion,
    target: z.literal('linkedin'),
    section: LinkedInSection,
    /** Proposed words, made only from the person's own facts. */
    wording: z.string().nullable(),
    ruleId: z.null(),
  }),
  z.object({
    ...suggestion,
    target: z.literal('resume'),
    section: RuleSection,
    wording: z.null(),
    /** The learned rule made from it, which the person switches on with their preferences. */
    ruleId: z.string().nullable(),
  }),
])
export type PeerSuggestion = z.infer<typeof PeerSuggestion>

export const PeerStudyDetail = z.object({
  study: PeerStudy,
  /** Voted up, then not voted on, then voted down. In the order they were found within each. */
  profiles: z.array(PeerProfile),
  suggestions: z.array(PeerSuggestion),
  /** Whether the person's own LinkedIn profile was read. */
  ownProfile: z.boolean(),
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
    '1 to use the profile as an example, -1 to leave it out, 0 to take the vote back.',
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
  state: PeerSuggestionState.describe(
    '"done" when the person made the change, "dismissed" when they do not want it, "suggested" to open it again.',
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
export const LearnFromPeersInput = StudyKey
export const LearnFromPeersResult = z.object({ outcome: z.enum(['done', 'failed', 'deleted']) })
export const SettlePeerStudyInput = StudyKey.extend({
  state: PeerStudyState,
  problem: z.string().max(100).nullable(),
})
export const SettlePeerLearningInput = StudyKey.extend({
  learnState: PeerLearnState,
  problem: z.string().max(100).nullable(),
})
/** False when the study is gone. The run then ends without saving anything. */
export const PeerStudyKept = z.object({ kept: z.boolean() })
