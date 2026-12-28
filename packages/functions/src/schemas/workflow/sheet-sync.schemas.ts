import { z } from 'zod'
import { Json } from '../../lib/json.js'

export const SheetSyncInput = z.object({})
export const SheetSyncStatus = z.object({
  configured: z.boolean(),
  dirty: z.number().int().nonnegative(),
  conflicts: z.number().int().nonnegative(),
  lastSyncedAt: z.string().optional(),
  error: z.string().optional(),
  queued: z.boolean().optional(),
  running: z.boolean().optional(),
})
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()])
const grid = z.array(z.array(scalar).max(15)).max(25_000)
export const ConnectorSnapshot = z.object({ requirements: grid, questions: grid })
export const ConnectorConfirm = ConnectorSnapshot.extend({
  token: z.string().min(1).max(200),
})
export const ConnectorPlan = z.object({
  token: z.string(),
  updates: z.array(z.object({ range: z.string(), values: z.array(z.array(Json)) })),
  preconditions: z.array(z.object({ range: z.string(), values: z.array(z.array(Json)) })),
  conflicts: z.number().int().nonnegative(),
})

// Fingerprints only. Run history must not hold the rows, which include private answers.
export const SheetRowMarks = z.array(
  z.object({ tab: z.string(), id: z.string(), digest: z.string() }),
)
const revision = z.number().int().nonnegative()
export const CatalogComparison = z.object({
  connected: z.boolean(),
  pulled: revision,
  toWrite: revision,
  conflicts: revision,
  queuedRevision: revision,
})
export const CatalogWrite = z.object({ connected: z.boolean(), rows: SheetRowMarks })
export const CatalogConfirmInput = z.object({ rows: SheetRowMarks, queuedRevision: revision })
export const CatalogConfirmation = z.object({ connected: z.boolean(), more: z.boolean() })
export const CatalogSyncResult = z.object({ state: z.enum(['synced', 'not-connected']) })
export const ConnectorPlanInput = CatalogConfirmInput
export const ConnectorPlanResult = z.object({ state: z.enum(['confirmed', 'expired']) })
