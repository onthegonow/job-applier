import { z } from 'zod'

/** Enough for every level of one kind of work and its usual variants. */
export const titlesPerRole = 30

export const Workplace = z.enum(['onsite', 'hybrid', 'remote'])
const reason = z.string().max(600)
const ideas = z.array(z.object({ text: z.string().max(100), reason })).max(10)

/** A step on the ladder of one kind of work, 1 for the lowest. Titles of the same rank share it. */
const level = z.number().int().min(1).max(20)
const Title = z.object({ title: z.string().min(1).max(100), level })
/** `level` is the highest one the person really held in this work, or that their experience supports. */
const Family = z.object({
  text: z.string().max(100),
  reason,
  level,
  titles: z.array(Title).min(1).max(titlesPerRole),
})

/** What to search for, as far as a résumé shows it. Each reason names what in it says so. */
export const SearchIdeas = z.object({
  /** Kinds of work, best fit first, each with its titles on every level. */
  roles: z.array(Family).max(5),
  industries: ideas,
  locations: ideas,
  workplaces: z.array(z.object({ text: Workplace, reason })).max(3),
  keywords: ideas,
  exclude: ideas,
})
export type SearchIdeas = z.infer<typeof SearchIdeas>

/** What the assistant is asked for. A kind of work with one or two titles is no ladder. */
export const SearchIdeasAnswer = SearchIdeas.extend({
  roles: z.array(Family.extend({ titles: z.array(Title).min(3).max(titlesPerRole) })).max(5),
})

/** The ideas as they are shown: most senior first, with the levels to aim for marked. */
export const ShownIdeas = SearchIdeas.extend({
  roles: z.array(
    Family.extend({
      titles: z.array(
        Title.extend({
          recommended: z
            .boolean()
            .describe('On the level the résumé shows now, or one step above it.'),
        }),
      ),
    }),
  ),
})
export type ShownIdeas = z.infer<typeof ShownIdeas>

export const SearchSuggestion = z.object({
  state: z.enum([
    /** Nobody asked for ideas from a saved résumé. */
    'none',
    'reading',
    /** They wait for the person. Nothing is searched for before a job search is saved. */
    'ready',
    /** The person said no to them or has saved a search since. They are kept for when they ask. */
    'settled',
    /** The file has no text in it, as in a scan. */
    'no_text',
    'failed',
  ]),
  /** Why it failed. */
  problem: z.string().nullable(),
  ideas: ShownIdeas.nullable(),
})
/** What is saved: the ideas, and whether the person said no to them. */
export const SavedIdeas = SearchIdeas.extend({ declined: z.boolean().optional() })
export type SearchSuggestion = z.infer<typeof SearchSuggestion>

// The steps carry the résumé's storage key and never its words.
export const SearchIdeasInput = z.object({ fileKey: z.string() })
export const StartSearchIdeasInput = SearchIdeasInput.extend({ provider: z.string() })
export const SaveSearchIdeasInput = SearchIdeasInput.extend({
  task: z.object({ taskId: z.string(), provider: z.string() }),
})
export const SearchIdeasSaved = z.object({ saved: z.boolean() })
export const SearchIdeasResult = z.object({ outcome: z.enum(['saved', 'no_text', 'replaced']) })
