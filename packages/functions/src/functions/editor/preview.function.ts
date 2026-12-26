import { z } from 'zod'
import { pikkuSessionlessFunc } from '#pikku/function'
import { previewMode, previewRefusal } from '../../lib/preview.js'

export const PreviewInput = z.object({})
export const PreviewState = z.object({ preview: z.boolean(), refusal: z.string() })

export const readPreviewState = pikkuSessionlessFunc({
  description: 'Say whether this server is a preview copy that refuses outbound work.',
  auth: false,
  readonly: true,
  input: PreviewInput,
  output: PreviewState,
  func: async () => ({ preview: previewMode(), refusal: previewRefusal }),
})
