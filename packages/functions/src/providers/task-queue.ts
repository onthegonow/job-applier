import type { JSONValue } from '@pikku/core/utils'
import { randomUUID } from 'node:crypto'
import type { ExpressionBuilder, Kysely, Updateable } from 'kysely'
import { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { digest } from '../job-applier/storage.js'
import {
  awaitedWork,
  Blocked,
  browserSeats,
  browserWork,
  type BrowserUse,
  type ErrorCode,
  type TaskError,
  Capability,
  changesOutside,
  gaveUp,
  maxUnused,
  noCall,
  oneLook,
} from './contract.js'
import { parseAnswer } from './parse-answer.js'
import { keepRemarks, mayDecline, offeredShape, splitAnswer, type Remark } from './remarks.js'

type Code = z.infer<typeof ErrorCode>

/** `interrupted` puts the task back. Any other reason ends it. */
export const ReleaseReason = z.enum([
  'interrupted',
  'needs_user',
  'quota',
  'signed_out',
  'unavailable',
])

export const SubmitOutcome = z.object({
  result: z.enum(['accepted', 'repair', 'failed', 'refused', 'incomplete']),
  message: z.string(),
})

export type Offer = {
  taskId: string
  provider: string
  runId?: string
  kind: string
  prompt: string
  /** JSON Schema of the answer. */
  schema: object
  deadlineMs: number
  /** What answers the worker's calls while it works. */
  steps?: { handler: string; context: Record<string, unknown> }
  /** Only for a browser task. */
  browser?: BrowserUse
  /** Hand it out once. When that claim is lost, what it did is unknown and it is never repeated. */
  once?: boolean
}

type Stored = Pick<
  Offer,
  'taskId' | 'provider' | 'kind' | 'deadlineMs' | 'runId' | 'once' | 'browser'
>

const maxClaims = 3
/** How often one task may move to the other browser. */
const maxMoves = 6
// Under the 50,000 characters above which the desktop app moves a tool result to a file,
// which a worker cannot open. Measured as JSON, because that is how a part travels.
const maxPart = 40_000
const announceAgainMs = 30 * 60_000

const tasks = 'jobApplierAssistantTasks'
const seats = 'jobApplierBrowserSeats'
/** All text but the request, which a task keeps while it waits for a browser. */
const parkedText = {
  prompt: null,
  answerSchema: null,
  answer: null,
  claimHash: null,
  stepHandler: null,
  stepContext: null,
}
const noText = { ...parkedText, request: null }
const parked = {
  ...parkedText,
  state: 'failed' as const,
  errorCode: 'no_browser' as const,
  errorEffects: 'none' as const,
  // Nothing was started, so it may be handed out again.
  claims: 0,
}
const browserOf = (browser?: BrowserUse) => ({
  browser: browser?.use ?? null,
  request: browser?.again ?? null,
  moves: browser?.moves ?? 0,
})
/** A form's or a message's own workflow keeps its remarks, because it knows what they must not repeat. */
const keepsOwn = (kind: string) => kind === awaitedWork
/** What an answer says about the browser it was asked in, when that could not do the work. */
const BrowserStop = z.enum(['signIn', 'browser'])
const stoppedBy = (value: unknown) =>
  BrowserStop.safeParse(Blocked.safeParse(splitAnswer(value).answer).data?.blocked).data
const AskedAgain = z.looseObject({ linkedin: z.boolean().optional(), turn: z.unknown().optional() })
/**
 * Whether a stop sends this task to wait for a browser here. The sign-in it can wait for is
 * LinkedIn's. An employer's form leaves the app's own browser in its workflow, which says why.
 */
function waitsAfter(
  stop: z.infer<typeof BrowserStop>,
  { browser, request }: { browser?: string | null; request?: string | null },
) {
  if (!request) return false
  const { linkedin, turn } = AskedAgain.parse(JSON.parse(request))
  return linkedin || !turn || (stop === 'browser' && browser === 'person')
}
/** Which claim made a call. It is kept beside the context of the calls. */
const Called = z.looseObject({
  calledBy: z.string().optional(),
  calls: z.number().default(0),
  kind: z.string().optional(),
})
const callsOf = (stored: string | null) => Called.parse(JSON.parse(stored ?? '{}'))
const newTask = {
  answer: null,
  claims: 0,
  rejected: 0,
  partsRead: 0,
  claimHash: null,
  claimSession: null,
  claimMs: null,
  announcedMs: null,
  errorCode: null,
  errorMessage: null,
  errorEffects: null,
  resumeMs: null,
  singleClaim: 0,
  toolMissing: 0,
  waiterRunId: null,
  begun: 0,
}

/** The caller checks its own schema too, so a rule JSON Schema cannot carry is not lost. */
function answerSchema(stored: string): z.ZodType {
  try {
    return z.fromJSONSchema(JSON.parse(stored))
  } catch {
    return z.unknown()
  }
}

/** Splits a prompt without changing it: the parts joined are the prompt. */
export function promptParts(prompt: string): string[] {
  const parts: string[] = []
  let start = 0
  do {
    let end = Math.min(prompt.length, start + maxPart)
    while (JSON.stringify(prompt.slice(start, end)).length > maxPart)
      end = start + Math.floor((end - start) / 2)
    // Keep a surrogate pair together.
    if (end < prompt.length && /[\ud800-\udbff]/.test(prompt[end - 1])) end -= 1
    parts.push(prompt.slice(start, end))
    start = end
  } while (start < prompt.length)
  return parts
}

/** False for work that is done at most once and was already handed out. */
const neverLost = (e: ExpressionBuilder<DB, typeof tasks>) =>
  e.or([e(`${tasks}.singleClaim`, '=', 0), e(`${tasks}.claims`, '=', 0)])

/** Work a person waits on first, then the oldest. */
const awaited = (e: ExpressionBuilder<DB, typeof tasks>) =>
  e.case().when(`${tasks}.kind`, '=', awaitedWork).then(0).else(1).end()

export type TaskQueue = ReturnType<typeof taskQueue>

/** Tasks a desktop assistant collects. Every change is one conditional statement. */
const pluginHook = 'plugin hook'

export function taskQueue(db: Kysely<DB>, now: () => number = Date.now) {
  /** Workflow runs that can still act. */
  const openRuns = db
    .selectFrom('workflowRuns')
    .select('workflowRunId')
    .where('status', 'in', ['running', 'suspended'])

  /**
   * Ends tasks whose workflow run is over or gone, then claims whose time is up. Every call
   * settles them first, so a crash or a cancelled run never leaves work to hand out.
   */
  async function expire() {
    await db
      .updateTable(tasks)
      .set({ ...noText, state: 'cancelled', updatedMs: now() })
      .where('state', 'in', ['waiting', 'claimed'])
      .where('runId', 'is not', null)
      .where('runId', 'not in', openRuns)
      .execute()
    await db
      .updateTable(tasks)
      .set({ ...noText, updatedMs: now() })
      .where('state', '=', 'failed')
      .where('request', 'is not', null)
      .where('runId', 'is not', null)
      .where('runId', 'not in', openRuns)
      .execute()
    const lapsed = await db
      .selectFrom(tasks)
      .select(['taskId', 'claims', 'claimHash', 'singleClaim'])
      .where('state', '=', 'claimed')
      .where((e) => e(e('claimMs', '+', e.ref('deadlineMs')), '<=', now()))
      .execute()
    for (const { taskId, claims, claimHash, singleClaim } of lapsed) {
      if (!claimHash) continue
      if (singleClaim) await lose(taskId, claimHash)
      else if (claims < maxClaims) await putBack(taskId, claimHash)
      else await fail(taskId, claimHash, 'timeout')
    }
  }

  /** Changes a claimed task, unless that claim is already over. */
  async function update(taskId: string, claimHash: string, values: Updateable<DB[typeof tasks]>) {
    const row = await db
      .updateTable(tasks)
      .set({ ...values, updatedMs: now() })
      .where('taskId', '=', taskId)
      .where('state', '=', 'claimed')
      .where('claimHash', '=', claimHash)
      .returning('taskId')
      .executeTakeFirst()
    return Boolean(row)
  }

  const putBack = (taskId: string, claimHash: string) =>
    update(taskId, claimHash, { state: 'waiting', claimHash: null, announcedMs: null })

  const fail = (
    taskId: string,
    claimHash: string,
    errorCode: Code,
    errorMessage?: string,
    toolMissing = 0,
  ) =>
    update(taskId, claimHash, { ...noText, state: 'failed', errorCode, errorMessage, toolMissing })

  /** Records that this caller called in just now. */
  async function saw(caller: string) {
    const seenMs = now()
    await db
      .insertInto('jobApplierAssistantSeen')
      .values({ caller, seenMs })
      .onConflict((c) => c.column('caller').doUpdateSet({ seenMs }))
      .execute()
  }
  async function lastSeen(caller: string) {
    const row = await db
      .selectFrom('jobApplierAssistantSeen')
      .select('seenMs')
      .where('caller', '=', caller)
      .executeTakeFirst()
    return row?.seenMs ?? null
  }

  /** Ends work that may have changed something outside before its claim was lost. */
  const lose = (taskId: string, claimHash: string, toolMissing = 0) =>
    update(taskId, claimHash, {
      ...noText,
      state: 'failed',
      errorCode: 'unknown_outcome',
      errorEffects: 'possible',
      toolMissing,
    })

  /** Browser tasks that workers have. */
  const claimedBrowser = db
    .selectFrom(tasks)
    .select((e) => e.fn.countAll<number>().as('n'))
    .where('state', '=', 'claimed')
    .where('kind', 'in', browserWork)
  /**
   * Runs that have the browser without a task in the queue: the assistant works inside the
   * run's own step, or the run is between two tasks. A run whose task waits here has none,
   * because the claim seats it.
   */
  const seated = db
    .selectFrom(seats)
    .select((e) => e.fn.countAll<number>().as('n'))
    .where('runId', 'in', openRuns)
    .where((e) =>
      e.not(
        e.exists(
          e
            .selectFrom(tasks)
            .select('taskId')
            .whereRef(`${tasks}.runId`, '=', `${seats}.runId`)
            .where('state', 'in', ['waiting', 'claimed'])
            .where('kind', 'in', browserWork),
        ),
      ),
    )
  /** Browser tasks that wait and are handed out before this one. */
  const ahead = (e: ExpressionBuilder<DB, typeof tasks>) =>
    e
      .selectFrom(`${tasks} as first`)
      .select((f) => f.fn.countAll<number>().as('n'))
      .where('first.state', '=', 'waiting')
      .where('first.kind', 'in', browserWork)
      .where((f) => {
        const rank = f.case().when('first.kind', '=', awaitedWork).then(0).else(1).end()
        const mine = awaited(e)
        const created = f.ref(`${tasks}.createdMs`)
        const sooner = f.or([
          f('first.createdMs', '<', created),
          f.and([
            f('first.createdMs', '=', created),
            f('first.taskId', '<', f.ref(`${tasks}.taskId`)),
          ]),
        ])
        return f.or([f(rank, '<', mine), f.and([f(rank, '=', mine), sooner])])
      })

  /** What can be claimed now, by this assistant if one is named, in the order it is handed out. */
  async function waiting(provider?: string) {
    await expire()
    const [rows, taken] = await Promise.all([
      db
        .selectFrom(tasks)
        .select(['taskId', 'kind'])
        .where('state', '=', 'waiting')
        .$if(!!provider, (q) => q.where('provider', '=', provider!))
        .orderBy(awaited)
        .orderBy('createdMs')
        .orderBy('taskId')
        .execute(),
      db.selectNoFrom((e) => e(claimedBrowser, '+', seated).as('n')).executeTakeFirstOrThrow(),
    ])
    // Only as many browser tasks as there are free seats, so no more are ever started.
    let free = browserSeats() - (taken.n ?? 0)
    return rows.filter(({ kind }) => !browserWork.some((work) => work === kind) || free-- > 0)
  }

  return {
    waiting,

    /** Stores a task, or attaches to it while it is open or its answer is not cleared. */
    async offer(offer: Offer) {
      const { taskId, provider, runId, kind, prompt, schema, deadlineMs, steps, once, browser } =
        offer
      await expire()
      const at = now()
      const fresh = {
        ...newTask,
        ...browserOf(browser),
        provider,
        runId: runId ?? null,
        kind,
        prompt,
        answerSchema: JSON.stringify(schema),
        stepHandler: steps?.handler ?? null,
        stepContext: steps ? JSON.stringify(steps.context) : null,
        singleClaim: once ? 1 : 0,
        deadlineMs,
        state: 'waiting' as const,
        createdMs: at,
        updatedMs: at,
      }
      await db
        .insertInto(tasks)
        .values({ taskId, ...fresh })
        .onConflict((c) =>
          c
            .column('taskId')
            .doUpdateSet(fresh)
            .where(neverLost)
            .where((e) =>
              e.or([
                e('jobApplierAssistantTasks.state', 'in', ['failed', 'cancelled']),
                e.and([
                  e('jobApplierAssistantTasks.state', '=', 'answered'),
                  e('jobApplierAssistantTasks.answer', 'is', null),
                ]),
              ]),
            ),
        )
        .execute()
    },

    /**
     * `kinds` is what this worker can do. Any other task stays for a worker that can. A browser
     * task is given out only while a seat is free, and only when its turn has come.
     */
    async claim(taskId: string, sessionId: string, kinds?: readonly string[]) {
      await expire()
      const claimToken = randomUUID()
      const at = now()
      const row = await db
        .updateTable(tasks)
        .set((e) => ({
          state: 'claimed',
          claims: e('claims', '+', 1),
          claimHash: digest(claimToken),
          claimSession: sessionId,
          claimMs: at,
          partsRead: 1,
          updatedMs: at,
        }))
        .where('taskId', '=', taskId)
        .where('state', '=', 'waiting')
        .$if(!!kinds, (q) => q.where('kind', 'in', kinds!))
        .where((e) =>
          e.or([
            e('kind', 'not in', browserWork),
            e(e(e(claimedBrowser, '+', seated), '+', ahead(e)), '<', browserSeats()),
          ]),
        )
        .returning(['prompt', 'answerSchema', 'deadlineMs', 'kind'])
        .executeTakeFirst()
      if (!row?.prompt || !row.answerSchema) return null
      const parts = promptParts(row.prompt)
      return {
        claimToken,
        part: 1,
        parts: parts.length,
        prompt: parts[0],
        schema: offeredShape(JSON.parse(row.answerSchema), Capability.parse(row.kind)) as Record<
          string,
          JSONValue
        >,
        deadlineMs: row.deadlineMs,
      }
    },

    /** A later part of a claimed prompt. Parts are read in order; null when that is broken. */
    async readPart(taskId: string, claimToken: string, part: number) {
      const claimHash = digest(claimToken)
      await expire()
      const row = await db
        .selectFrom(tasks)
        .select(['prompt', 'partsRead'])
        .where('taskId', '=', taskId)
        .where('state', '=', 'claimed')
        .where('claimHash', '=', claimHash)
        .executeTakeFirst()
      if (!row?.prompt || part > row.partsRead + 1) return null
      const parts = promptParts(row.prompt)
      if (part < 1 || part > parts.length) return null
      const partsRead = Math.max(part, row.partsRead)
      if (!(await update(taskId, claimHash, { partsRead }))) return null
      return { part, parts: parts.length, prompt: parts[part - 1] }
    },

    /**
     * Renews the claim of a worker that asks for leave, and says what answers it. Null when the
     * claim is over, the task has no such calls, or its rules were not all read yet.
     */
    async step(taskId: string, claimToken: string) {
      const claimHash = digest(claimToken)
      await expire()
      const row = await db
        .selectFrom(tasks)
        .select(['prompt', 'partsRead', 'stepHandler', 'stepContext'])
        .where('taskId', '=', taskId)
        .where('state', '=', 'claimed')
        .where('claimHash', '=', claimHash)
        .executeTakeFirst()
      if (!row?.prompt || !row.stepHandler) return null
      if (row.partsRead < promptParts(row.prompt).length) return null
      const { calledBy, calls: before, ...context } = callsOf(row.stepContext)
      const calls = calledBy === claimHash ? before + 1 : 1
      const stepContext = JSON.stringify({ ...context, calledBy: claimHash, calls })
      if (!(await update(taskId, claimHash, { claimMs: now(), stepContext }))) return null
      return { handler: row.stepHandler, context: context as unknown }
    },

    /** The hook of an installed plugin asked about a call, so it can spare questions. */
    hookAsked: () => saw(pluginHook),
    hookWorks: async () => (await lastSeen(pluginHook)) !== null,

    /** Whether the calls of this claimed task change nothing outside. */
    async onlyReads(taskId: string) {
      const row = await db
        .selectFrom(tasks)
        .select('kind')
        .where('taskId', '=', taskId)
        .where('state', '=', 'claimed')
        .executeTakeFirst()
      return !!row && !changesOutside(Capability.parse(row.kind))
    },

    async submit(
      taskId: string,
      claimToken: string,
      answer: string,
    ): Promise<z.infer<typeof SubmitOutcome>> {
      const claimHash = digest(claimToken)
      await expire()
      const refused = {
        result: 'refused' as const,
        message: 'This claim is over. Stop working on this task.',
      }
      const row = await db
        .selectFrom(tasks)
        .select(['prompt', 'answerSchema', 'rejected', 'partsRead', 'singleClaim', 'kind', 'runId'])
        .select(['request', 'begun', 'moves', 'browser', 'stepContext'])
        .where('taskId', '=', taskId)
        .where('state', '=', 'claimed')
        .where('claimHash', '=', claimHash)
        .executeTakeFirst()
      if (!row?.prompt || !row.answerSchema) return refused
      const { length } = promptParts(row.prompt)
      if (row.partsRead < length)
        return {
          result: 'incomplete',
          message: `Only ${row.partsRead} of ${length} parts were read. Read the rest first.`,
        }
      const parsed = parseAnswer(
        answer,
        answerSchema(row.answerSchema),
        mayDecline(Capability.parse(row.kind)),
      )
      const keep = async () => {
        if (keepsOwn(row.kind)) return
        // A message that is sent stands in its prompt, and no remark may repeat it.
        const hidden = changesOutside(Capability.parse(row.kind)) ? [row.prompt!] : []
        await keepRemarks(db, { taskId, runId: row.runId }, parsed.remarks, hidden)
      }
      const own = row.browser === 'background'
      if (parsed.ok && own && !row.begun && Blocked.safeParse(parsed.value).success) {
        const { calledBy, calls, kind } = callsOf(row.stepContext)
        const called = calledBy === claimHash
        // Asked once to look again, a worker that still stops is believed.
        if (called && calls < 2 && kind === 'outreach' && !row.rejected) {
          const kept = await update(taskId, claimHash, { rejected: 1 })
          const message = oneLook + ' Read the page again with `browser_read`, then go on.'
          return kept ? { result: 'repair', message } : refused
        }
        if (!called) {
          const again = !row.rejected
          const message = noCall + (again ? ' Call `browser_open` first, then do the task.' : '')
          const kept = again
            ? await update(taskId, claimHash, { rejected: 1 })
            : await fail(taskId, claimHash, 'invalid_output', message)
          return kept ? { result: again ? 'repair' : 'failed', message } : refused
        }
      }
      if (parsed.ok) {
        const stop = stoppedBy(parsed.value)
        const toolMissing = stop === 'browser' ? 1 : 0
        const done =
          // When the app's own browser is gone, the app has moved the task already.
          stop &&
          !(own && toolMissing) &&
          waitsAfter(stop, row) &&
          !row.begun &&
          row.moves < maxMoves
            ? { ...parked, errorMessage: stop, toolMissing }
            : { ...noText, state: 'answered' as const, answer, toolMissing }
        const accepted = await update(taskId, claimHash, done)
        if (accepted) await keep()
        return accepted ? { result: 'accepted', message: 'Accepted. The task is done.' } : refused
      }
      if (parsed.stop) {
        const ended = await fail(taskId, claimHash, 'needs_user')
        if (ended) await keep()
        return ended ? { result: 'accepted', message: 'Accepted. The task is over.' } : refused
      }
      if (row.rejected) {
        const ended = row.singleClaim
          ? await lose(taskId, claimHash)
          : await fail(taskId, claimHash, 'invalid_output', parsed.message)
        if (ended) await keep()
        return ended ? { result: 'failed', message: parsed.message } : refused
      }
      const kept = await update(taskId, claimHash, { rejected: 1 })
      return kept ? { result: 'repair', message: parsed.message } : refused
    },

    /** Ends a claim early. False when the claim was already over. */
    async release(taskId: string, claimToken: string, reason: z.infer<typeof ReleaseReason>) {
      const claimHash = digest(claimToken)
      await expire()
      const row = await db
        .selectFrom(tasks)
        .select(['claims', 'kind', 'singleClaim'])
        .where('taskId', '=', taskId)
        .where('claimHash', '=', claimHash)
        .executeTakeFirst()
      const toolMissing = reason === 'unavailable' && row && row.kind !== 'text' ? 1 : 0
      if (row?.singleClaim) return lose(taskId, claimHash, toolMissing)
      return reason === 'interrupted' && row && row.claims < maxClaims
        ? putBack(taskId, claimHash)
        : fail(taskId, claimHash, reason, undefined, toolMissing)
    },

    /**
     * How many tasks wait for this assistant, or 0 when all of them were already announced. Otherwise a thread
     * that cannot start a worker would be woken again after every turn.
     */
    async announce(repeat: boolean, provider: string) {
      const ready = await waiting(provider)
      if (!ready.length) return 0
      const { length } = ready
      const at = now()
      const news = await db
        .updateTable(tasks)
        .set({ announcedMs: at })
        .where('state', '=', 'waiting')
        // A browser task behind a full seat is announced when its turn comes.
        .where(
          'taskId',
          'in',
          ready.map(({ taskId }) => taskId),
        )
        .$if(!repeat, (q) =>
          q.where((e) =>
            e.or([e('announcedMs', 'is', null), e('announcedMs', '<', at - announceAgainMs)]),
          ),
        )
        .returning('taskId')
        .execute()
      return news.length ? length : 0
    },

    /**
     * Takes a browser seat for a workflow run, or says that it must wait. A run asks before its
     * first browser task and keeps the seat until it is over. Nothing is released or timed.
     */
    async seat(runId: string) {
      await expire()
      const mine = db.selectFrom(seats).select('runId').where('runId', '=', runId)
      if (await mine.executeTakeFirst()) return true
      await db.deleteFrom(seats).where('runId', 'not in', openRuns).execute()
      await db
        .insertInto(seats)
        .columns(['runId', 'takenMs'])
        .expression(
          db
            .selectNoFrom((e) => [e.val(runId).as('runId'), e.val(now()).as('takenMs')])
            .where((e) => e(e(claimedBrowser, '+', seated), '<', browserSeats())),
        )
        .onConflict((c) => c.column('runId').doNothing())
        .execute()
      return Boolean(await mine.executeTakeFirst())
    },

    /**
     * Records work that is done once, by an assistant that runs inside the calling step. False
     * when it already began: if that call died, the task ends as unknown and is not repeated.
     */
    async begin({ taskId, provider, runId, kind, deadlineMs, browser }: Stored) {
      await expire()
      const at = now()
      const row = {
        ...newTask,
        ...noText,
        browser: browser?.use ?? null,
        moves: browser?.moves ?? 0,
        provider,
        runId: runId ?? null,
        kind,
        state: 'claimed' as const,
        singleClaim: 1,
        claims: 1,
        claimHash: digest(randomUUID()),
        claimMs: at,
        // The turn ends itself at its deadline, so this one only finds a dead one.
        deadlineMs: deadlineMs + 60_000,
        createdMs: at,
        updatedMs: at,
      }
      const begun = await db
        .insertInto(tasks)
        .values({ taskId, ...row })
        .onConflict((c) => c.column('taskId').doUpdateSet(row).where(neverLost))
        .returning('taskId')
        .executeTakeFirst()
      return Boolean(begun)
    },

    /** Stores the outcome of a task that was never offered to a worker. */
    async store(
      { taskId, provider, kind, deadlineMs, runId, once, browser }: Stored,
      startedMs: number,
      outcome: ({ answer: string } | { error: TaskError }) & { remarks?: Remark[] },
    ) {
      const before = await db
        .selectFrom(tasks)
        .select('begun')
        .where('taskId', '=', taskId)
        .executeTakeFirst()
      const begun = before?.begun ?? 0
      const stop =
        browser && 'answer' in outcome ? stoppedBy(JSON.parse(outcome.answer)) : undefined
      const parks = !!stop && waitsAfter(stop, { browser: browser?.use, request: browser?.again })
      const error = 'error' in outcome ? outcome.error : undefined
      const unused = gaveUp(error?.message)
      const waits =
        !!browser?.again &&
        !begun &&
        browser.moves < (unused ? maxUnused : maxMoves) &&
        (parks || unused || error?.code === 'no_browser')
      const result = waits
        ? { ...parked, request: browser.again, errorMessage: stop ?? null }
        : 'answer' in outcome
          ? { state: 'answered' as const, answer: outcome.answer }
          : {
              state: 'failed' as const,
              errorCode: outcome.error.code,
              errorMessage: outcome.error.message,
              errorEffects: outcome.error.effects,
              resumeMs: outcome.error.resumeAt ?? null,
            }
      const row = {
        ...newTask,
        ...noText,
        // Work that never began may be asked again. Any other may not.
        browser: browser?.use ?? null,
        moves: browser?.moves ?? 0,
        begun,
        ...(once && !waits && !('error' in outcome && outcome.error.effects === 'none')
          ? { singleClaim: 1, claims: 1 }
          : {}),
        provider,
        runId: runId ?? null,
        kind,
        deadlineMs,
        createdMs: startedMs,
        updatedMs: now(),
        ...result,
      }
      await db
        .insertInto(tasks)
        .values({ taskId, ...row })
        .onConflict((c) => c.column('taskId').doUpdateSet(row))
        .execute()
      if (outcome.remarks && !keepsOwn(kind))
        await keepRemarks(db, { taskId, runId }, outcome.remarks)
    },

    /** A worker is about to do more than read, so from now on the task stays in its browser. */
    async startedWork(taskId: string) {
      await db.updateTable(tasks).set({ begun: 1 }).where('taskId', '=', taskId).execute()
    },

    /**
     * Ends the attempt of a worker whose browser cannot do the task. The task then waits to be
     * asked in one that can. False when it was started, or may not move: then it ends where it is.
     */
    async park(taskId: string, stop: z.infer<typeof BrowserStop>) {
      const task = await db
        .selectFrom(tasks)
        .select(['browser', 'request'])
        .where('taskId', '=', taskId)
        .executeTakeFirst()
      if (!task || !waitsAfter(stop, task)) return false
      const row = await db
        .updateTable(tasks)
        .set({ ...parked, errorMessage: stop, updatedMs: now() })
        .where('taskId', '=', taskId)
        .where('state', '=', 'claimed')
        .where('request', 'is not', null)
        .where('begun', '=', 0)
        .where('moves', '<', maxMoves)
        .returning('taskId')
        .executeTakeFirst()
      return Boolean(row)
    },

    /** The browser of the tasks that workers have now: the person's, if any of them needs it. */
    async browserOut() {
      const row = await db
        .selectFrom(tasks)
        .select('browser')
        .where('state', '=', 'claimed')
        .where('browser', 'is not', null)
        .orderBy('browser', 'desc')
        .executeTakeFirst()
      return row?.browser ?? null
    },

    /** A task that waits for a browser. Undefined when it does not, or nobody wants it any more. */
    async parked(taskId: string) {
      await expire()
      return db
        .selectFrom(tasks)
        .selectAll()
        .where('taskId', '=', taskId)
        .where('state', '=', 'failed')
        .where('errorCode', '=', 'no_browser')
        .where('request', 'is not', null)
        .executeTakeFirst()
    },

    /** Withdraws a task that no worker has. */
    async withdraw(taskId: string) {
      await db
        .updateTable(tasks)
        .set({ ...noText, state: 'cancelled', updatedMs: now() })
        .where('taskId', '=', taskId)
        .where((e) => e.or([e('state', '=', 'waiting'), e('request', 'is not', null)]))
        .where('state', 'in', ['waiting', 'failed'])
        .execute()
    },

    /** Lets others use the browser while this run waits for the person. */
    async leaveSeat(runId: string) {
      await db.deleteFrom(seats).where('runId', '=', runId).execute()
    },

    /**
     * Records which provider a task belongs to before it is asked, and returns the one recorded
     * first. A later run for the same task then stays with it, whatever was chosen since.
     */
    async pin(taskId: string, provider: string) {
      const at = now()
      await db
        .insertInto(tasks)
        .values({
          ...newTask,
          ...noText,
          taskId,
          provider,
          runId: null,
          kind: 'text',
          deadlineMs: 0,
          state: 'cancelled',
          createdMs: at,
          updatedMs: at,
        })
        .onConflict((c) => c.column('taskId').doNothing())
        .execute()
      const row = await db
        .selectFrom(tasks)
        .select('provider')
        .where('taskId', '=', taskId)
        .executeTakeFirstOrThrow()
      return row.provider
    },

    /** Whether a run was cut off after it clicked or typed. What was finished has lost its answer. */
    async cutOff(runId: string) {
      const row = await db
        .selectFrom(tasks)
        .select('taskId')
        .where('runId', '=', runId)
        .where('kind', '=', awaitedWork)
        .where('begun', '=', 1)
        .where((e) => e.or([e('state', '!=', 'answered'), e('answer', 'is not', null)]))
        .executeTakeFirst()
      return !!row
    },

    /** Whether the app itself made every click of this run's work, in its own browser. */
    async watched(runId: string) {
      const rows = await db
        .selectFrom(tasks)
        .select('browser')
        .where('runId', '=', runId)
        .where('kind', '=', awaitedWork)
        .execute()
      return rows.length > 0 && rows.every(({ browser }) => browser === 'background')
    },

    /** The task a run asked last. */
    async ofRun(runId: string) {
      return db
        .selectFrom(tasks)
        .select(['provider', 'state', 'errorCode', 'resumeMs'])
        .where('runId', '=', runId)
        .orderBy('updatedMs', 'desc')
        .limit(1)
        .executeTakeFirst()
    },

    /** Who has a task and when its usage limit resets, without settling anything. */
    async peek(taskId: string) {
      return db
        .selectFrom(tasks)
        .select(['provider', 'resumeMs', 'browser', 'errorMessage'])
        .where('taskId', '=', taskId)
        .executeTakeFirst()
    },

    async read(taskId: string) {
      await expire()
      return db.selectFrom(tasks).selectAll().where('taskId', '=', taskId).executeTakeFirst()
    },

    /** Names the workflow run to tell when this task ends. One that has ended keeps none. */
    async watch(taskId: string, waiterRunId: string) {
      await db
        .updateTable(tasks)
        .set({ waiterRunId })
        .where('taskId', '=', taskId)
        .where('state', 'in', ['waiting', 'claimed'])
        .execute()
    },

    /** The tasks that ended and whose waiting runs were not told yet. */
    async untold() {
      const rows = await db
        .selectFrom(tasks)
        .select(['taskId', 'waiterRunId'])
        .where('waiterRunId', 'is not', null)
        .where('state', 'not in', ['waiting', 'claimed'])
        .execute()
      return rows.map(({ taskId, waiterRunId }) => ({ taskId, waiterRunId: waiterRunId! }))
    },
    async told(taskId: string, waiterRunId: string) {
      await db
        .updateTable(tasks)
        .set({ waiterRunId: null })
        .where('taskId', '=', taskId)
        .where('waiterRunId', '=', waiterRunId)
        .execute()
    },

    /** Ends a task that nobody finished in time. */
    async giveUp(taskId: string) {
      const claimed = await db
        .selectFrom(tasks)
        .select('claimHash')
        .where('taskId', '=', taskId)
        .where('state', '=', 'claimed')
        .where('singleClaim', '=', 1)
        .executeTakeFirst()
      if (claimed?.claimHash) await lose(taskId, claimed.claimHash)
      await db
        .updateTable(tasks)
        .set({ ...noText, state: 'failed', errorCode: 'timeout', updatedMs: now() })
        .where('taskId', '=', taskId)
        .where('state', 'in', ['waiting', 'claimed'])
        .execute()
    },

    /** Cancels an open task. Of an answered one only the text goes. */
    async clear(taskId: string) {
      await db
        .updateTable(tasks)
        .set({ ...noText, state: 'cancelled', updatedMs: now() })
        .where('taskId', '=', taskId)
        .where('state', 'in', ['waiting', 'claimed'])
        .execute()
      await db.updateTable(tasks).set(noText).where('taskId', '=', taskId).execute()
    },

    /**
     * Lets work that ended be asked again under its ID, also work that is otherwise asked once. Only
     * for a caller that knows from the saved records that nothing was sent. `failed` is work whose
     * own outcome is unknown, which needs the app to have seen every click.
     */
    async reopen(taskId: string, failed = false) {
      await db
        .updateTable(tasks)
        .set({ ...noText, state: 'cancelled', claims: 0, begun: 0, updatedMs: now() })
        .where('taskId', '=', taskId)
        .where('state', 'in', ['answered', 'cancelled', ...(failed ? ['failed' as const] : [])])
        .execute()
    },

    /** Keeps a few words about how a task ended, for the person to read. They outlive its text. */
    async explain(taskId: string, errorMessage: string) {
      await db.updateTable(tasks).set({ errorMessage }).where('taskId', '=', taskId).execute()
    },

    /** The main thread asked for work just now, so it listens. */
    listening: () => saw('thread'),
    threadSeen: () => lastSeen('thread'),

    /** A call of this assistant's main thread was answered just now, so it and its plugin work. */
    called: (assistant: string) => saw('called:' + assistant),
    calledAt: (assistant: string) => lastSeen('called:' + assistant),

    /** That call came from an outdated copy of the plugin which this app did not install. */
    calledFromCopy: (assistant: string) => saw('copy:' + assistant),
    copySeen: (assistant: string) => lastSeen('copy:' + assistant),

    /** The main thread of this assistant was refused just now, because its plugin is too old. */
    refusedOld: (assistant: string) => saw('old-plugin:' + assistant),
    oldSeen: (assistant: string) => lastSeen('old-plugin:' + assistant),

    /** True while a worker has one of this provider's tasks. */
    async working(provider: string) {
      await expire()
      const claimed = await db
        .selectFrom(tasks)
        .select('taskId')
        .where('provider', '=', provider)
        .where('state', '=', 'claimed')
        .limit(1)
        .executeTakeFirst()
      return !!claimed
    },

    /** True when the latest evidence is an accepted answer, not a sign-out. */
    async signInConfirmed(provider: string) {
      const latest = await db
        .selectFrom(tasks)
        .select('state')
        .where('provider', '=', provider)
        .where((e) => e.or([e('state', '=', 'answered'), e('errorCode', '=', 'signed_out')]))
        .orderBy('updatedMs', 'desc')
        .limit(1)
        .executeTakeFirst()
      return latest?.state === 'answered'
    },

    /** The kinds of work whose latest finished task did not have the tools it needed. */
    async missingTools(provider: string) {
      const rows = await db
        .selectFrom(tasks)
        .select(['kind', 'toolMissing'])
        .where('provider', '=', provider)
        .where('kind', '!=', 'text')
        .where('claims', '>', 0)
        .where((e) => e.or([e('state', '=', 'answered'), e('toolMissing', '=', 1)]))
        .orderBy('updatedMs', 'desc')
        .execute()
      const latest = (part: string) => rows.find(({ kind }) => kind.startsWith(part))?.toolMissing
      return {
        browser: Boolean(latest('browser.')),
        mail: Boolean(latest('connector.gmail.')),
      }
    },

    /** The sign-out or usage limit that the provider's latest work ran into, if it still counts. */
    async standing(provider: string) {
      const latest = await db
        .selectFrom(tasks)
        .select(['errorCode', 'resumeMs'])
        .where('provider', '=', provider)
        .where((e) =>
          e.or([e('state', '=', 'answered'), e('errorCode', 'in', ['signed_out', 'quota'])]),
        )
        .orderBy('updatedMs', 'desc')
        .limit(1)
        .executeTakeFirst()
      if (!latest?.errorCode || (latest.resumeMs !== null && latest.resumeMs <= now())) return null
      return latest
    },
  }
}
