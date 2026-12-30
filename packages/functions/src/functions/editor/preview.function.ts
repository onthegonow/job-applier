import { z } from 'zod'
import { pikkuSessionlessFunc } from '#pikku/function'
import { previewMode, previewRefusal } from '../../lib/preview.js'

export const PreviewInput = z.object({})
export const PreviewState = z.object({
  preview: z.boolean(),
  refusal: z.string(),
  /** The commit that a development server started on. */
  commit: z.string().optional(),
})

export const readPreviewState = pikkuSessionlessFunc({
  description: 'Say whether this server is a preview copy that refuses outbound work.',
  auth: false,
  readonly: true,
  input: PreviewInput,
  output: PreviewState,
  func: async ({ variables }) => ({
    preview: previewMode(),
    refusal: previewRefusal,
    commit: await variables.get('JOB_APPLIER_DEV_COMMIT'),
  }),
})
