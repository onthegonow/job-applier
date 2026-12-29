import { z } from 'zod'
import { SearchSuggestion } from './search-ideas.schemas.js'

const name = z.string().min(1).max(100)

export const RoleTarget = z.object({
  name: name.describe('The kind of role, whatever its level, such as "Nurse".'),
  titles: z
    .array(name)
    .min(1)
    .max(12)
    .describe(
      'The job titles to look for, one for each level the person picked, such as "Registered Nurse" and "Head Nurse".',
    ),
})
export type RoleTarget = z.infer<typeof RoleTarget>
export const IndustryTarget = z.object({ name })

/** Order is the priority, most important first, in each list on its own. */
export const SearchTargets = z.object({
  roles: z
    .array(RoleTarget)
    .max(10)
    .describe('The kinds of role, most important first. The first three count most.'),
  industries: z
    .array(IndustryTarget)
    .max(10)
    .describe(
      'The industries, most important first, in an order of their own. Empty means that any is fine.',
    ),
})
export type SearchTargets = z.infer<typeof SearchTargets>

export const SearchTargetsView = SearchTargets.extend({
  /** Raised by each save. */
  version: z.number(),
  /** The person put them in order. Until then the order counts in no score. */
  ranked: z.boolean(),
  /** Null: nothing chosen yet. */
  savedAt: z.number().nullable(),
  /** What the main résumé suggests. Only the person makes it a target. */
  suggested: z.object({
    state: SearchSuggestion.shape.state,
    problem: z.string().nullable(),
    roles: z.array(
      z.object({
        name: z.string(),
        reason: z.string(),
        /** `fits`: the résumé supports this level now. */
        titles: z.array(z.object({ title: z.string(), fits: z.boolean() })),
      }),
    ),
    industries: z.array(z.object({ name: z.string(), reason: z.string() })),
  }),
})
export type SearchTargetsView = z.infer<typeof SearchTargetsView>

export const SearchTargetsInput = z.object({})
export const SaveSearchTargetsInput = SearchTargets.extend({
  version: z.number().int().min(0).describe('The `version` that readSearchTargets gave.'),
}).describe('Both lists as a whole. They replace the saved ones, so repeat what stays.')
