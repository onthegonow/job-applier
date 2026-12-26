import { addTagMiddleware, pikkuMiddleware } from '#pikku/middleware'
import { refuseInPreview } from '../lib/preview.js'

/** Refuses functions tagged `outbound`: work for an assistant, inside or outside the app. */
export const refuseOutboundInPreview = pikkuMiddleware(async (_services, _wire, next) => {
  refuseInPreview()
  await next()
})

addTagMiddleware('outbound', [refuseOutboundInPreview])
