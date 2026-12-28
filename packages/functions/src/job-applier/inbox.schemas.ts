import { z } from 'zod'
export const FeedInput = z.object({
  session: z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/),
  ack: z.number().int().nonnegative().optional(),
  check: z.boolean().optional(),
})
export const FeedView = z.object({
  configured: z.boolean(),
  enabled: z.boolean(),
  busy: z.boolean(),
  lastCheck: z.number(),
  error: z.string().nullable(),
  events: z.array(
    z.object({
      sequence: z.number(),
      jobId: z.string().nullable(),
      kind: z.string(),
      summary: z.string(),
      /** When it happened. For mail, when it was sent. */
      occurredAt: z.number(),
      /** When the app recorded it, which decides how long it is news. */
      recordedAt: z.number(),
      url: z.string().nullable(),
    }),
  ),
})
