import { z } from 'zod'

export const Workplace = z.enum(['onsite', 'hybrid', 'remote'])
const reason = z.string().max(600)
const ideas = z.array(z.object({ text: z.string().max(100), reason })).max(10)

/** What to search for, as far as a résumé shows it. Each reason names what in it says so. */
export const SearchIdeas = z.object({
  roles: ideas,
  locations: ideas,
  workplaces: z.array(z.object({ text: Workplace, reason })).max(3),
  keywords: ideas,
  exclude: ideas,
})
export type SearchIdeas = z.infer<typeof SearchIdeas>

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
  ideas: SearchIdeas.nullable(),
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
