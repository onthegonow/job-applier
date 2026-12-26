import { UnauthorizedError } from '#pikku/error'
import { pikkuMiddleware } from '#pikku/middleware'
import { allowsAssistant } from '../providers/task-access.js'

export const assistantOnly = pikkuMiddleware({
  name: 'assistantOnly',
  description:
    "Requires this installation's assistant token. Refuses everything in a preview copy.",
  func: async (_services, { http }, next) => {
    if (!allowsAssistant(http?.request?.header('authorization')))
      throw new UnauthorizedError('Use the Job Applier plugin.')
    await next()
  },
})
