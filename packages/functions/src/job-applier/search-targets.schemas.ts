import { z } from 'zod'
import { SearchSuggestion, ShownIdeas, titlesPerRole } from './search-ideas.schemas.js'

const name = z.string().min(1).max(100)
/** How many of each a person can pick. Deleted ones do not count. */
export const targetLimits = { list: 10, titles: titlesPerRole, name: 100, deleted: 500 }

/** How much the rest of the job search can hold: entries of each kind, and characters in one. */
export const searchLimits = {
  ...{ locations: 10, keywords: 20, exclude: 20, queries: 20 },
  ...{ length: 100, query: 500 },
}

export const RoleTarget = z.object({
  name: name.describe('The kind of role, whatever its level, such as "Nurse".'),
  titles: z
    .array(name)
    .min(1)
    .max(targetLimits.titles)
    .describe(
      'The job titles to look for, one for each level the person picked, such as "Registered Nurse" and "Head Nurse". Whole titles only, never a level alone such as "Head".',
    ),
  active: z
    .boolean()
    .describe(
      'Whether jobs are searched for this role now. One that is off keeps its place, and nothing uses it.',
    ),
})
export const IndustryTarget = z.object({ name })
const names = z.array(name).max(targetLimits.deleted)
/** What the person deleted. No suggestion brings it back, only the person. */
export const DeletedTargets = z.object({ roles: names, titles: names, industries: names })
export type DeletedTargets = z.infer<typeof DeletedTargets>

/** Order is the priority, most important first, in each list on its own. */
export const SearchTargets = z.object({
  roles: z
    .array(RoleTarget)
    .max(targetLimits.list)
    .describe('The kinds of role, most important first. The first three count most.'),
  industries: z
    .array(IndustryTarget)
    .max(targetLimits.list)
    .describe(
      'The industries, most important first, in an order of their own. Empty means that any is fine.',
    ),
  deleted: DeletedTargets,
})
export type SearchTargets = z.infer<typeof SearchTargets>

/** What to search for now, as `readTargets` gives it. */
export const SearchedRole = RoleTarget.omit({ active: true })
export type UsedTargets = Pick<SearchTargets, 'industries'> & {
  roles: z.infer<typeof SearchedRole>[]
  ranked: boolean
}

export const SearchTargetsView = SearchTargets.extend({
  /** Raised by each save. */
  version: z.number(),
  /** The person put them in order. Until then the order counts in no score. */
  ranked: z.boolean(),
  /** Null: nothing chosen yet. */
  savedAt: z.number().nullable(),
  /** Job scores are being brought up to date. */
  scoring: z.boolean(),
  /** What the main résumé suggests. Only the person makes it a target. */
  suggested: z.object({
    state: SearchSuggestion.shape.state,
    problem: z.string().nullable(),
    roles: z.array(
      z.object({
        name: z.string(),
        reason: z.string(),
        /** Most senior first. A higher `level` is more senior, on the ladder of this work. */
        titles: ShownIdeas.shape.roles.element.shape.titles,
        coveredBy: z
          .string()
          .nullable()
          .describe(
            'The role in `roles` that is the same kind of work, or null. Its titles belong into that role and never into a new one.',
          ),
      }),
    ),
    industries: z.array(z.object({ name: z.string(), reason: z.string() })),
  }),
})
export type SearchTargetsView = z.infer<typeof SearchTargetsView>

export const SearchTargetsInput = z.object({})
export const SaveSearchTargetsInput = SearchTargets.extend({
  roles: z
    .array(
      RoleTarget.extend({
        active: RoleTarget.shape.active
          .optional()
          .describe(
            'Whether jobs are searched for this role now. Left out, a saved role stays as it is, and a new one is off unless it is the only one. The first role is switched on when all are off.',
          ),
      }),
    )
    .max(targetLimits.list)
    .describe('The kinds of role, most important first. The first three that are on count most.'),
  deleted: DeletedTargets.optional().describe(
    'Everything the person deleted, by name, so that no suggestion brings it back. To delete something, leave it out of the lists and add its name here to what was there. A name that is in the lists again is no longer deleted. Leave it out to change nothing.',
  ),
  version: z.number().int().min(0).describe('The `version` that readSearchTargets gave.'),
}).describe('Both lists as a whole. They replace the saved ones, so repeat what stays.')
