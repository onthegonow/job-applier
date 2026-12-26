import type { Kysely } from 'kysely'
import { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { macAppVersion, pathExists, previewCopy } from '../../job-applier/storage.js'
import type { Blocker, Provider, ProviderStatus, TaskError } from '../contract.js'
import { programOf } from '../detect.js'
import { storedTask } from '../stored-task.js'
import { assistantAccess, chosenThread } from '../task-access.js'
import { taskQueue } from '../task-queue.js'
import { claudeApp } from './apps.js'

const { id } = claudeApp

// Only what this provider can see without a task.
const problems: Partial<Record<z.infer<typeof Blocker>, string>> = {
  not_installed: 'The Claude app is not installed.',
  no_plugin: 'The Job Applier plugin has not connected from Claude yet.',
  no_thread: 'Choose the main Claude thread for Job Applier.',
  not_listening:
    'The main Claude thread is busy or not listening. Send it a message to start it again.',
}

const messages: Record<TaskError['code'], string> = {
  signed_out: 'Sign in to the Claude app to continue.',
  quota: 'The Claude usage limit is reached.',
  timeout: 'The task took too long.',
  interrupted: 'Claude stopped before finishing.',
  invalid_output: 'The answer was not valid JSON.',
  needs_user: 'Claude needs your input to finish this.',
  unknown_outcome: 'The outcome is not known.',
  unavailable: 'Claude cannot do this task yet.',
  cancelled: 'The task was cancelled.',
}

// The waiter calls in every few seconds, so a longer silence means it is not running.
const listeningMs = 90_000

type Deps = {
  kysely: Kysely<DB>
  /** The desktop app's bundle. */
  app?: string
}

export function claudeDesktopProvider({
  kysely,
  app = programOf(claudeApp) ?? claudeApp.paths[0],
}: Deps): Provider {
  const queue = taskQueue(kysely)

  async function blocker(): Promise<z.infer<typeof Blocker> | null> {
    if (!pathExists(app)) return 'not_installed'
    // The plugin reads this file to find the app.
    if (!previewCopy()) assistantAccess()
    const { plugin, thread } = await queue.lastSeen()
    if (plugin === null) return 'no_plugin'
    if (!chosenThread(claudeApp.wokenBy)) return 'no_thread'
    if (thread === null || Date.now() - thread > listeningMs) return 'not_listening'
    return null
  }

  return {
    id,
    blocker,
    ...storedTask(queue, id, messages),

    async status(): Promise<ProviderStatus> {
      if (!previewCopy()) assistantAccess()
      const version = await macAppVersion(app)
      const installed = pathExists(app)
      const signedIn = await queue.signInConfirmed(id)
      const { plugin, thread } = await queue.lastSeen()
      const missing = await blocker()
      return {
        installed,
        // Job Applier never starts the app, so this only says that it can be opened.
        launches: installed,
        signedIn,
        version,
        capabilities: installed ? ['text'] : [],
        collector: {
          signIn: signedIn ? 'confirmed' : 'not confirmed',
          pluginSeenAt: plugin,
          threadSeenAt: thread,
          problem: missing && (problems[missing] ?? null),
        },
      }
    },

    /** Stores the task for the desktop app to claim. A worker has no effects outside it. */
    async start(request) {
      const { taskId, capability, prompt, schema, deadlineMs } = request
      const task = { taskId, provider: id, kind: capability, deadlineMs }
      const refused =
        capability !== 'text' || previewCopy()
          ? 'unavailable'
          : request.signal.aborted
            ? 'cancelled'
            : null
      if (refused) {
        const error = { code: refused, message: messages[refused], effects: 'none' } as const
        await queue.store(task, Date.now(), { error })
        return
      }
      assistantAccess()
      await queue.offer({
        ...task,
        runId: request.runId,
        prompt,
        schema: z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }),
      })
    },
  }
}
