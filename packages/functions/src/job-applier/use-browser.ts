// The one way a workflow step gets work done in a browser. It follows the person's choice, and says
// what happens when Job Applier's own browser cannot do it: a sign-in that is over, or a browser
// that does not start, moves the work to the person's browser. A limit or a restriction never does, and
// neither does a check on LinkedIn. `waitForTextTask` waits for the answer and carries out the move.
// An employer's application form goes to the person's browser for any stop that sent nothing. The
// workflow's step `lookForHumanCheck` decides on that.
import type { Kysely } from 'kysely'
import { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { Capability, changesOutside, type TaskRequest } from '../providers/contract.js'
import { chosenProvider, startTask, type StartedTask } from '../providers/registry.js'
import { shareBrowserChoice } from '../providers/task-access.js'
import { taskQueue } from '../providers/task-queue.js'
import { bindSteps, StepHandlerName, type StepServices } from '../providers/task-steps.js'
import { browserChoice } from '../services/background-browser.js'
import { inBackground } from './browser-steps.js'
import { placed, Turn, turnThread, turnWanted } from './form-steps.js'
import { browserRun } from './outreach.js'

type Db = Kysely<DB>
/** What is asked again in the other browser. It is stored with the task and deleted with it. */
const Again = z.object({
  capability: Capability,
  prompt: z.string(),
  schema: z.record(z.string(), z.unknown()),
  effort: z.enum(['medium', 'high']),
  deadlineMs: z.number(),
  linkedin: z.boolean(),
  title: z.string(),
  steps: z
    .object({ handler: StepHandlerName, context: z.record(z.string(), z.unknown()) })
    .nullable(),
  turn: Turn.nullable(),
})
const toAskAgain = (request: TaskRequest<unknown>) =>
  JSON.stringify({
    ...request,
    schema: z.toJSONSchema(request.schema, { io: 'input', unrepresentable: 'any' }),
    linkedin: !!request.linkedin,
    title: request.thread?.title ?? 'Job Applier task',
    steps: request.steps
      ? { handler: request.steps.handler, context: request.steps.context }
      : null,
    turn: request.thread?.turn ?? null,
  } satisfies z.input<typeof Again> & Record<string, unknown>)

type Place = {
  use: 'background' | 'person'
  /** Whether that browser can do the work, as far as the app knows. */
  ready: boolean
  /** Only while the person chose Job Applier's browser. Their own choice is never switched. */
  moves: boolean
}

/** Which browser does this work now. It also notices a sign-in the person has just finished. */
async function place(services: StepServices, linkedin: boolean): Promise<Place> {
  const browser = services.backgroundBrowser
  const now = await browser?.state()
  if (!browser || now?.use !== 'background') return { use: 'person', ready: true, moves: false }
  const signedOut = linkedin && now.linkedin === 'signed_out'
  if (!signedOut && (now.startFailedAt === null || (await browser.starts())))
    return { use: 'background', ready: true, moves: true }
  return { use: 'person', ready: now.personProblem === null, moves: true }
}

/** Whether a step may drive Job Applier's own browser itself. Otherwise it asks `useBrowser`. */
export const ownBrowserReady = async (services: StepServices) =>
  (await place(services, true)).use === 'background'

const goesOn = 'Work that needs it goes on in the person’s own browser meanwhile.'
const waits = {
  signed_out: 'The person’s own browser is signed out of LinkedIn too, so that work waits.',
  not_connected: 'The person’s own browser is not connected either, so that work waits.',
}

/** Tells the main thread and the tray what falls back and why: once for each expiry. */
async function tellFallback(db: Db) {
  const { use, linkedin, expiredAt, startFailedAt, personProblem, personAt } =
    await browserChoice(db)
  if (use !== 'background') return
  const signedOut = linkedin === 'signed_out'
  const since = signedOut ? expiredAt : startFailedAt
  if (since === null) return
  const why = signedOut
    ? 'Job Applier’s browser is signed out of LinkedIn.'
    : 'Job Applier’s browser did not start.'
  const now = personProblem ? waits[personProblem as keyof typeof waits] : goesOn
  const next = signedOut ? 'The person signs in under Settings.' : 'Check it under Settings.'
  const key = ['browser', signedOut ? 'signed-out' : 'start', since]
  await db
    .insertInto('jobApplierEvents')
    .values({
      eventKey: [...key, ...(personProblem ? ['waits', personAt] : [])].join(':'),
      jobId: null,
      kind: 'browserFallback',
      occurredAt: Date.now(),
      summary: [why, now, next].join(' '),
    })
    .onConflict((c) => c.column('eventKey').doNothing())
    .execute()
}

async function ask<T>(
  services: StepServices,
  request: TaskRequest<T>,
  provider: string,
  { use, ready, moves }: Place,
  moved: number,
) {
  const { kysely: db } = services
  const { taskId, runId, deadlineMs, capability: kind, steps } = request
  const queue = taskQueue(db)
  const browser = { use, again: moves ? toAskAgain(request) : null, moves: moved }
  if (moves && use === 'person') await tellFallback(db)
  if (!ready) {
    const had = await queue.read(taskId)
    const kept =
      had && (!['failed', 'cancelled'].includes(had.state) || (had.singleClaim && had.claims))
    const task = { taskId, provider, runId, deadlineMs, kind, browser, once: changesOutside(kind) }
    const message = 'No browser that is signed in can do this now.'
    if (!kept)
      await queue.store(task, Date.now(), {
        error: { code: 'no_browser', message, effects: 'none' },
      })
    return { taskId, provider, browser: use }
  }
  const asked: TaskRequest<T> =
    use === 'background'
      ? { ...inBackground(services, request), browser }
      : {
          ...request,
          browser,
          // The person's browser gets text to enter only through these calls.
          steps: steps && {
            ...steps,
            async answer(call) {
              await queue.startedWork(taskId)
              return steps.answer(call)
            },
          },
        }
  // Saved before the work begins, so that a restart knows which browser had it.
  const turn = request.thread?.turn
  if (turn) await placed(db, turn, use, moves && use === 'person' && !request.linkedin)
  return { ...(await startTask(db, asked, provider)), browser: use }
}

/**
 * Asks for one piece of work in the browser the person chose, and says which one got it. The run
 * must hold the browser already and then wait with `waitForTextTask`, whose result names the
 * browser that did it in the end. `person` asks in the person's own browser, whatever they chose.
 */
export async function useBrowser<T>(
  services: StepServices,
  request: TaskRequest<T>,
  provider = chosenProvider(),
  person = false,
): Promise<StartedTask & { browser: 'background' | 'person' }> {
  const where: Place = person
    ? { use: 'person', ready: true, moves: false }
    : await place(services, !!request.linkedin)
  return ask(services, request, provider, where, 0)
}

/**
 * Lets the workers use the person's browser only while a task for it is out, or always when the
 * person chose it. Called whenever a task goes out or ends.
 */
export async function shareTaskBrowser(db: Db) {
  const use = (await taskQueue(db).browserOut()) ?? (await browserChoice(db)).use
  shareBrowserChoice(use === 'background')
}

/** Records what stopped a task that waits for a browser, and tells the person about it. */
export async function noteStop(db: Db, taskId: string) {
  const task = await taskQueue(db).parked(taskId)
  if (!task) return
  // The app saw no sign-in page, but the worker did. Else it would be asked there again.
  if (task.browser === 'background' && task.errorMessage === 'signIn')
    await db
      .updateTable('jobApplierBackgroundBrowser')
      .set((e) => ({
        linkedin: 'signed_out',
        expiredMs: e.fn.coalesce('expiredMs', e.val(task.updatedMs)),
      }))
      .where('linkedin', 'is not', 'check')
      .execute()
  // Null when it was not asked anywhere: what is wrong is known already.
  if (task.browser === 'person' && task.errorMessage)
    await db
      .updateTable('jobApplierBackgroundBrowser')
      .set({
        personProblem: task.errorMessage === 'signIn' ? 'signed_out' : 'not_connected',
        personMs: task.updatedMs,
      })
      .where('personProblem', 'is', null)
      .execute()
  await tellFallback(db)
}

/** Whether a task that waits can be asked now. A task that nobody wants waits no longer. */
export async function browserReady(services: StepServices, taskId: string) {
  const queue = taskQueue(services.kysely)
  const task = await queue.parked(taskId)
  if (!task) return { ready: true, once: false }
  const { turn, linkedin } = Again.parse(JSON.parse(task.request!))
  if (turn && !(await turnWanted(services.kysely, turn))) {
    await queue.withdraw(taskId)
    return { ready: true, once: false }
  }
  const once = changesOutside(Capability.parse(task.kind))
  const { ready } = await place(services, linkedin)
  if (!task.runId) return { ready, once }
  // Other work may use the browser while this run waits for the person.
  if (!ready) await queue.leaveSeat(task.runId)
  return { ready: ready && (await queue.seat(task.runId)), once }
}

/** Asks a task that waited again, under its own ID. Once it was asked, this changes nothing. */
export async function askAgain(services: StepServices, taskId: string) {
  const { kysely: db } = services
  const task = await taskQueue(db).parked(taskId)
  if (!task) return
  const { schema, steps, title, turn, ...again } = Again.parse(JSON.parse(task.request!))
  const { linkedin, capability } = again
  const runId = task.runId ?? undefined
  const thread = turn
    ? turnThread(db, turn, title, capability === 'browser.act')
    : {
        title,
        opened: async () => {},
        async verify() {
          if (linkedin && (await browserRun(db)) !== runId) throw new Error('expired')
        },
      }
  const where = await place(services, linkedin)
  await ask(
    services,
    {
      ...again,
      taskId,
      runId,
      // A cancel is found by `verify`, which is asked before every action.
      thread,
      signal: new AbortController().signal,
      tools: [],
      schema: z.fromJSONSchema(schema),
      steps: steps ? bindSteps(services, steps.handler, steps.context) : undefined,
    },
    task.provider,
    where,
    task.moves + 1,
  )
}
