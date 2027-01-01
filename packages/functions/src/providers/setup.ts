import type { z } from 'zod'
import { ConflictError } from '#pikku/error'
import type { SingletonServices } from '#pikku/function'
import {
  AssistantProblem,
  type AssistantView,
  type SetupView,
} from '../schemas/providers/provider.schemas.js'
import { HELD } from '../job-applier/pause.js'
import { readBinding, type Binding } from '../job-applier/lead-feed.js'
import { nextRun } from '../lib/start-once.js'
import { textProviders } from './adapters/index.js'
import { assistantApps, type AssistantApp } from './adapters/apps.js'
import { Blocker } from './contract.js'
import { isInstalled } from './detect.js'
import { fixOf } from './fix-words.js'
import { heardFrom, mainThreadOf, onOldPlugin } from './main-thread.js'
import { activeAssistant, chooseAssistant, readSettings } from './settings.js'
import { shareAccess } from './task-access.js'
import { taskQueue } from './task-queue.js'

type Services = Pick<SingletonServices, 'kysely' | 'workflowService'>
type View = z.infer<typeof AssistantView>
type Setup = z.infer<typeof SetupView>
type Heard = Awaited<ReturnType<typeof heardFrom>>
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

/** What only silence can cause. A thread that is heard from later shows that it is over. */
const reachable: readonly string[] = Blocker.exclude(['cannot_open', 'signed_out']).options

/**
 * How ready an installed assistant is, only from what the app has seen: what is missing, what its
 * main thread did since it was chosen, and its last check. Without any of it, it is not checked.
 */
async function readiness(
  services: Services,
  app: AssistantApp,
  binding: Binding | null,
  heard: Heard | null,
): Promise<Trouble> {
  const queue = taskQueue(services.kysely)
  const blocker = (await providerOf(services, app.id)?.blocker?.()) ?? null
  if (blocker && blocker !== 'not_listening') return problem(blocker)
  const run = await lastCheck(services, app.id)
  const over = !run || ['completed', 'failed', 'cancelled'].includes(run.status)
  // A check that Pause holds is not going on.
  const held = run?.status === 'suspended' && run.error?.code === HELD
  if (blocker) {
    if (!over && !held) return { ...unchecked, state: 'checking' }
    // Silence says something about a thread that was heard before, or that a check looked for.
    const looked =
      run?.status === 'failed' &&
      run.error?.message === blocker &&
      run.updatedAt.getTime() >= (binding?.boundMs ?? 0)
    return heard?.last || looked ? problem(blocker) : unchecked
  }
  const ready = async (): Promise<Trouble> => {
    const { errorCode = null, resumeMs = null } = (await queue.standing(app.id)) ?? {}
    const { data } = AssistantProblem.safeParse(errorCode)
    return data ? problem(data, resumeMs) : { ...unchecked, state: 'ready' }
  }
  const otherwise = (trouble: Trouble) => (heard?.works ? ready() : trouble)
  if (!over) return otherwise(held ? unchecked : { ...unchecked, state: 'checking' })
  if (run?.status === 'completed') return ready()
  if (run?.status !== 'failed') return otherwise(unchecked)
  const { data: seen } = AssistantProblem.safeParse(run.error?.message)
  // What was missing then is there now, so the check is worth repeating.
  if (seen && reachable.includes(seen)) return otherwise(unchecked)
  const failure = seen ? undefined : await queue.ofRun(run.id)
  // The check gave up on a task that nobody answered.
  const unanswered = failure?.state === 'cancelled' ? 'timeout' : 'check_failed'
  const code = seen ?? AssistantProblem.safeParse(failure?.errorCode).data ?? unanswered
  const answeredSince = (heard?.called ?? 0) > run.updatedAt.getTime()
  const trouble = problem(code, failure?.resumeMs)
  return code === 'timeout' && answeredSince ? otherwise(trouble) : trouble
}

const providerOf = (services: Services, id: string) =>
  textProviders(services.kysely).find((each) => each.id === id)

/** Gives the main thread of this assistant the app's tools, or takes them away. */
export async function connectTools(services: Services, id: string, on: boolean) {
  const tools = providerOf(services, id)?.appTools
  if (!tools)
    throw new ConflictError('Job Applier has no plugin for this assistant. Choose the other one.')
  await (on ? tools.connect() : tools.disconnect())
}

async function look(
  services: Services,
  app: AssistantApp,
  declined: string[],
  binding: Binding | null,
  heardNow: Heard | null,
): Promise<View> {
  const installed = isInstalled(app)
  const { id, name, download, icon, wokenBy, threadVariable } = app
  const heard = binding?.assistant === id ? heardNow : null
  const tools = installed ? (providerOf(services, id)?.appTools?.state() ?? null) : null
  // The chat loads this app's code from any copy, so its calls work and the settings look right.
  const uploaded = installed && !!heard?.copy
  // An assistant that is not installed is never asked anything.
  const trouble = installed
    ? await readiness(services, app, binding, heard)
    : problem('not_installed')
  return {
    id,
    name,
    download,
    icon,
    missing: await taskQueue(services.kysely).missingTools(id),
    wokenBy,
    threadVariable,
    installed,
    ...trouble,
    fix: fixOf(trouble),
    // The plugin finds each copy of the app itself, so one that another copy installed can work.
    tools: uploaded ? 'out_of_date' : tools === 'other_copy' && heard?.works ? 'shared' : tools,
    uploaded,
    thread: binding?.assistant === id ? 'chosen' : declined.includes(id) ? 'declined' : 'open',
    questions:
      installed && app.hook
        ? {
            off: readSettings()?.unasked ?? null,
            works: await taskQueue(services.kysely).hookWorks(),
          }
        : null,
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
  const heard = binding && (await heardFrom(services.kysely, binding))
  const assistants = await Promise.all(
    assistantApps.map((app) => look(services, app, settings?.withoutThread ?? [], binding, heard)),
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
      ? mainThreadOf(binding, heard?.last, await onOldPlugin(services.kysely, binding))
      : null,
    active: activeAssistant()?.id ?? null,
    unreadable: settings === null,
    ...nextStepOf(assistants, chosen),
  }
}
