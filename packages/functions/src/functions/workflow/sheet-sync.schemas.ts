import { z } from 'zod'

export const SheetSyncInput = z.object({})
export const SheetSyncStatus = z.object({
  configured: z.boolean(),
  dirty: z.number().int().nonnegative(),
  conflicts: z.number().int().nonnegative(),
  lastSyncedAt: z.string().optional(),
  error: z.string().optional(),
  queued: z.boolean().optional(),
})
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()])
const grid = z.array(z.array(scalar).max(15)).max(25_000)
export const ConnectorSnapshot = z.object({ requirements: grid, questions: grid })
export const ConnectorConfirm = ConnectorSnapshot.extend({
  token: z.string().regex(/^[a-f0-9]{64}$/),
})
export const ConnectorPlan = z.object({
  token: z.string(),
  updates: z.array(z.object({ range: z.string(), values: z.array(z.array(z.unknown())) })),
  preconditions: z.array(z.object({ range: z.string(), values: z.array(z.array(z.unknown())) })),
  conflicts: z.number().int().nonnegative(),
})
