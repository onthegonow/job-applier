import { ConflictError, UnauthorizedError } from '#pikku/error'
import { pikkuMiddleware } from '#pikku/middleware'
import { pluginHeader, pluginVersion, updateStep } from '../providers/adapters/plugin-files.js'
import { allowsAssistant } from '../providers/task-access.js'

export const assistantOnly = pikkuMiddleware({
  name: 'assistantOnly',
  description:
    "Requires this installation's assistant token and the plugin version this copy installs. Refuses everything in a preview copy.",
  func: async (_services, { http }, next) => {
    if (!allowsAssistant(http?.request?.header('authorization')))
      throw new UnauthorizedError('Use the Job Applier plugin.')
    const sent = http?.request?.header(pluginHeader)
    if (sent !== pluginVersion) throw new ConflictError(updateStep(sent))
    await next()
  },
})
