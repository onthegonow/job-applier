import { addError, PikkuError, UnauthorizedError } from '#pikku/error'
import { pikkuMiddleware } from '#pikku/middleware'
import { pluginHeader, pluginVersion, updateStep } from '../providers/adapters/plugin-files.js'
import { allowsAssistant } from '../providers/task-access.js'

/** Its own status, so the plugin can pass on these words and no other refusal's. */
export class OldPluginError extends PikkuError {}
addError(OldPluginError, { status: 426, message: 'Update the Job Applier plugin.' })

export const assistantOnly = pikkuMiddleware({
  name: 'assistantOnly',
  description:
    "Requires this installation's assistant token and the plugin version this copy installs. Refuses everything in a preview copy.",
  func: async (_services, { http }, next) => {
    if (!allowsAssistant(http?.request?.header('authorization')))
      throw new UnauthorizedError('Use the Job Applier plugin.')
    const sent = http?.request?.header(pluginHeader)
    if (sent !== pluginVersion) throw new OldPluginError(updateStep(sent))
    await next()
  },
})

export const currentPlugin = pikkuMiddleware({
  name: 'currentPlugin',
  description:
    'Tells a plugin of another version to update, on the routes that the lead command also calls without a plugin.',
  func: async (_services, { http }, next) => {
    const sent = http?.request?.header(pluginHeader)
    if (sent && sent !== pluginVersion) throw new OldPluginError(updateStep(sent))
    await next()
  },
})
