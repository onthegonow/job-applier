import type { z } from 'zod'
import { ConflictError } from '#pikku/error'
import type { SingletonServices } from '#pikku/function'
import {
  AssistantProblem,
  type AssistantView,
  type SetupView,
} from '../functions/providers/provider.schemas.js'
import { readBinding, type Binding } from '../job-applier/lead-feed.js'
import { nextRun } from '../lib/start-once.js'
import { textProviders } from './adapters/index.js'
import { assistantApps, type AssistantApp } from './adapters/apps.js'
import { Blocker } from './contract.js'
import { isInstalled } from './detect.js'
import { fixOf } from './fix-words.js'
import { mainThreadOf, onOldPlugin } from './main-thread.js'
import { activeAssistant, chooseAssistant, readSettings } from './settings.js'
import { shareAccess } from './task-access.js'
import { taskQueue } from './task-queue.js'

type Services = Pick<SingletonServices, 'kysely' | 'workflowService'>
type View = z.infer<typeof AssistantView>
type Setup = z.infer<typeof SetupView>
type Trouble = Pick<View, 'state' | 'problem' | 'resumeAt'>

/** One check per assistant at a time. Its run is the only record of how it went. */
export const checkRun = (provider: string) =>
  ({ workflow: 'checkAssistant', key: 'setup:' + provider }) as const

const problem = (code: View['problem'], resumeAt: number | null = null): Trouble => ({
  state: 'problem',
  problem: code,
  resumeAt,
})
const unchecked: Trouble = { state: 'unchecked', problem: null, resumeAt: null }

async function lastCheck({ kysely, workflowService }: Services, id: string) {
  const { runId, start } = await nextRun(
    { kysely, workflowService },
    { ...checkRun(id), again: 'never' },
  )
  return start ? null : ((await workflowService?.getRun(runId)) ?? null)
}

/** How ready an installed assistant is, from what can be seen and its last check. */
async function readiness(services: Services, app: AssistantApp): Promise<Trouble> {
  const queue = taskQueue(services.kysely)
  const provider = providerOf(services, app.id)
  const blocker = (await provider?.blocker?.()) ?? null
  const run = await lastCheck(services, app.id)
  if (run && !['completed', 'failed', 'cancelled'].includes(run.status))
    return { state: 'checking', problem: null, resumeAt: null }
  if (run?.status === 'completed') {
    if (blocker) return problem(blocker)
    const { errorCode = null, resumeMs = null } = (await queue.standing(app.id)) ?? {}
    const { data } = AssistantProblem.safeParse(errorCode)
    return data ? problem(data, resumeMs) : { ...unchecked, state: 'ready' }
  }
  if (blocker) return problem(blocker)
  if (run?.status !== 'failed') return unchecked
  const { data: seen } = AssistantProblem.safeParse(run.error?.message)
  if (seen) {
    // What was missing then is there now, so the check is worth repeating.
    const visible = Blocker.safeParse(seen).success && !['cannot_open', 'signed_out'].includes(seen)
    return visible ? unchecked : problem(seen)
  }
  const failure = await queue.ofRun(run.id)
  return problem(
    AssistantProblem.safeParse(failure?.errorCode).data ?? 'check_failed',
    failure?.resumeMs,
  )
}

const providerOf = (services: Services, id: string) =>
  textProviders(services.kysely).find((each) => each.id === id)

/** Gives the main thread of this assistant the app's tools, or takes them away. */
export async function connectTools(services: Services, id: string, on: boolean) {
  const tools = providerOf(services, id)?.appTools
  if (!tools) throw new ConflictError('This assistant has no plugin.')
  await (on ? tools.connect() : tools.disconnect())
}

async function look(
  services: Services,
  app: AssistantApp,
  declined: string[],
  binding: Binding | null,
): Promise<View> {
  const installed = isInstalled(app)
  const { id, name, download, wokenBy, threadVariable } = app
  // An assistant that is not installed is never asked anything.
  const trouble = installed ? await readiness(services, app) : problem('not_installed')
  return {
    id,
    name,
    download,
    missing: await taskQueue(services.kysely).missingTools(id),
    wokenBy,
    threadVariable,
    installed,
    ...trouble,
    fix: fixOf(trouble),
    tools: installed ? (providerOf(services, id)?.appTools?.state() ?? null) : null,
    thread: binding?.assistant === id ? 'chosen' : declined.includes(id) ? 'declined' : 'open',
  }
}

/** The next thing to do, and the assistant it concerns. */
export function nextStepOf(
  assistants: View[],
  chosen: string | null,
): Pick<Setup, 'next' | 'about'> {
  const installed = assistants.filter((each) => each.installed)
  const subject = chosen
    ? assistants.find(({ id }) => id === chosen)
    : installed.length === 1
      ? installed[0]
      : undefined
  if (!subject) return { next: installed.length ? 'choose' : 'install', about: null }
  const step = (next: Setup['next']) => ({ next, about: subject.id })
  if (!subject.installed) return step('install')
  if (subject.state === 'unchecked') return step('check')
  if (subject.state === 'checking') return step('wait')
  // Asked once: after a no, it is a problem the person can come back to.
  if (subject.problem === 'no_thread' && subject.thread === 'open') return step('thread')
  if (subject.state === 'problem') return step('fix')
  return step(subject.thread === 'open' ? 'thread' : 'done')
}

export async function readSetup(services: Services): Promise<Setup> {
  shareAccess()
  const settings = readSettings()
  const binding = await readBinding(services.kysely)
  const assistants = await Promise.all(
    assistantApps.map((app) => look(services, app, settings?.withoutThread ?? [], binding)),
  )
  let chosen = settings?.provider ?? null
  const installed = assistants.filter((each) => each.installed)
  // The only assistant there is, once it has shown that it works.
  if (!chosen && installed.length === 1 && installed[0].state === 'ready') {
    chooseAssistant(installed[0].id)
    chosen = installed[0].id
  }
  return {
    assistants,
    chosen,
    mainThread: binding
      ? mainThreadOf(
          binding,
          await taskQueue(services.kysely).threadSeen(),
          await onOldPlugin(services.kysely, binding),
        )
      : null,
    active: activeAssistant()?.id ?? null,
    unreadable: settings === null,
    ...nextStepOf(assistants, chosen),
  }
}
