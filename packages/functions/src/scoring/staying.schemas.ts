import { z } from 'zod'

/** What a posting or an employer's own website can say about how long the role and the business last. */
export const factKinds = [
  ...(['team', 'budget', 'reportsTo', 'level', 'size', 'funding', 'sells'] as const),
] as const
export const StayingFact = z.object({
  kind: z.enum(factKinds),
  /** Word for word. A quote that is not in its source is dropped. */
  quote: z.string().max(300),
  from: z.enum(['posting', 'employer']),
})
export type StayingFact = z.infer<typeof StayingFact>

/** From this many facts on, staying power counts in full. */
export const enoughFacts = 3

export const Staying = z.object({
  facts: z.array(StayingFact).max(12),
  /** Whether the role is still needed next year. Null when no fact says so. */
  role: z.string().max(300).nullable(),
  /** Whether the business lasts. */
  business: z.string().max(300).nullable(),
})
export type Staying = z.infer<typeof Staying>
