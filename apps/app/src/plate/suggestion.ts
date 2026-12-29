import type { z } from 'zod'
import type { EditImpact } from '../../../../packages/functions/src/job-applier/outline.schemas'

export type Suggestion = {
  field: string
  text: string
  reason: string
  requirementIds: string[]
  /** Null for polish. Left out for the person's own changes and in older proposals. */
  impact?: z.infer<typeof EditImpact> | null
  placeholder?: string
  example?: string
}
