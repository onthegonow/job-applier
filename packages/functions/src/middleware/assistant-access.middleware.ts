import { z } from 'zod'
import { addError, PikkuError, UnauthorizedError } from '#pikku/error'
import { pikkuMiddleware } from '#pikku/middleware'
import {
  appName,
  pluginHeader,
  pluginVersion,
  threadHeader,
  updateStep,
} from '../providers/adapters/plugin-files.js'
import { allowsAssistant } from '../providers/task-access.js'
import { taskQueue } from '../providers/task-queue.js'
import { readBinding } from '../job-applier/lead-feed.js'
import { jobApplierPaths } from '../job-applier/storage.js'

/** Its own status, so the plugin can pass on these words and no other refusal's. */
export class OldPluginError extends PikkuError {}
addError(OldPluginError, { status: 426, message: 'Update the Job Applier plugin.' })

/** Where the plugins of both assistants, old ones too, say which thread calls. */
const Calling = z.object({
  session: z.string().optional(),
  thread: z.string().optional(),
  caller: z.object({ thread: z.string().optional() }).optional(),
})

export const anyPlugin = pikkuMiddleware({
  name: 'anyPlugin',
  description:
    "Requires this installation's assistant token, from a plugin of any version. Refuses everything in a preview copy.",
  func: async (_services, { http }, next) => {
    if (!allowsAssistant(http?.request?.header('authorization')))
      throw new UnauthorizedError('Use the Job Applier plugin.')
    await next()
  },
})

export const assistantOnly = pikkuMiddleware({
  name: 'assistantOnly',
  description:
    "Requires this installation's assistant token and the plugin code this copy publishes. Refuses everything in a preview copy.",
  func: async ({ kysely }, { http }, next) => {
    if (!allowsAssistant(http?.request?.header('authorization')))
      throw new UnauthorizedError('Use the Job Applier plugin.')
    const sent = http?.request?.header(pluginHeader)
    // An open chat loads this app's code by itself, so another version could not.
    if (sent !== pluginVersion) {
      // Kept for the main thread only, so that Settings can say why nothing is heard from it.
      const { data } = Calling.safeParse(await http?.request?.data().catch(() => null))
      const thread = data?.session ?? data?.thread ?? data?.caller?.thread
      const main = thread ? await readBinding(kysely) : null
      if (main && main.thread === thread) await taskQueue(kysely).refusedOld(main.assistant)
      throw new OldPluginError(updateStep(sent, appName(jobApplierPaths().root)))
    }
    await next()
  },
})

export const heardFromThread = pikkuMiddleware({
  name: 'heardFromThread',
  description:
    'Records that a call of the main thread was answered. The plugin’s waiter has its own record.',
  func: async ({ kysely, logger }, { http }, next) => {
    await next()
    const thread = http?.request?.header(threadHeader)
    if (!thread || !allowsAssistant(http?.request?.header('authorization'))) return
    try {
      const main = await readBinding(kysely)
      if (main?.thread === thread) await taskQueue(kysely).called(main.assistant)
    } catch {
      // The call itself was done, so it must not look as if it failed.
      logger.warn('A call of the main thread was not recorded.')
    }
  },
})

export const currentPlugin = pikkuMiddleware({
  name: 'currentPlugin',
  description:
    'Tells a plugin of another version to update, on the routes that the lead command also calls without a plugin.',
  func: async (_services, { http }, next) => {
    const sent = http?.request?.header(pluginHeader)
    if (sent && sent !== pluginVersion)
      throw new OldPluginError(updateStep(sent, appName(jobApplierPaths().root)))
    await next()
  },
})
