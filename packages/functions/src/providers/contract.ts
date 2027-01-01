import { z } from 'zod'
import type { Remark } from './remarks.js'
import type { BoundSteps } from './task-steps.js'

export const Capability = z.enum([
  'text',
  'connector.gmail.read',
  /** Sends one message the person approved, as the task gives it. Never anything else. */
  'connector.gmail.send',
  'connector.calendar.read',
  'connector.calendar.write',
  'connector.sheets.write',
  'notes.list',
  'notes.fetch',
  'browser.read',
  'browser.act',
  'lead.wake',
])

export const ErrorCode = z.enum([
  'signed_out',
  'quota',
  'timeout',
  'interrupted',
  'invalid_output',
  'needs_user',
  'unknown_outcome',
  'unavailable',
  'cancelled',
  /** No browser could do it and nothing was started. It waits to be asked in one that can. */
  'no_browser',
])

/** What can stop an assistant before a task is tried. Each has its own message and fix. */
export const Blocker = z.enum([
  'preview',
  'not_installed',
  'cannot_open',
  'signed_out',
  'no_plugin',
  'no_thread',
  'old_plugin',
  'not_listening',
])

/** What an `interrupted` task says when sleep or a lost connection cut it off. */
export const unreachable =
  'The assistant could not be reached, because the Mac was asleep or offline.'

/**
 * What a task says when its assistant gave up in Job Applier's own browser without one call. Only
 * the app knows whether that browser is there, so such an answer says nothing about it.
 */
export const noCall = 'The assistant stopped without one call to the browser.'
/** A send that ended after one look, while the page may still have been filling in. */
export const oneLook = 'The assistant stopped after one look at the page.'
/** How often a task is asked again after such a stop. */
export const maxUnused = 2
/** Stops that are no answer: nothing was clicked, so the task may be asked again. */
export const gaveUp = (message?: string) => message === noCall || message === oneLook

export type TaskRequest<T> = {
  taskId: string
  capability: z.infer<typeof Capability>
  prompt: string
  /** Must be synchronous: an async refinement or transform makes every answer invalid. */
  schema: z.ZodType<T>
  effort: 'medium' | 'high'
  tools: readonly string[]
  deadlineMs: number
  signal: AbortSignal
  /** The workflow run that waits for the answer. When it is over, the task is too. */
  runId?: string
  /** It needs the person's LinkedIn sign-in, so a browser without one is no use. */
  linkedin?: boolean
  /** The browser it is asked in, and what to ask should it move to the other one. */
  browser?: BrowserUse
  /** What the worker may ask the app while it works, such as leave to send. */
  steps?: BoundSteps
  /** Only for an assistant that is started and can be asked in one lasting thread per job. */
  thread?: {
    title: string
    id?: string
    opened: (id: string) => Promise<void>
    /** Throws when the work is no longer wanted. */
    verify: () => Promise<void>
    /** Each browser action it reports, with the problem it met. */
    acted?: (issue?: string) => Promise<void>
    /** The saved request it belongs to. From it the thread is found again after a restart. */
    turn?: { jobId: string; requestId: string; attempt: number }
  }
}

export type BrowserUse = {
  use: 'background' | 'person'
  /** JSON. Null when the task stays where it is, whatever happens. */
  again: string | null
  /** How often it moved already. */
  moves: number
}

export type TaskError = {
  code: z.infer<typeof ErrorCode>
  /** Safe to show and log. Never holds prompt or answer text. */
  message: string
  effects: 'none' | 'possible'
  /** Epoch milliseconds, when a quota reset time is known. */
  resumeAt?: number
}

export type RunRecord = {
  taskId: string
  provider: string
  model: string | null
  startedAt: number
  durationMs: number
  error: TaskError['code'] | null
}

export type TaskResult<T> =
  | {
      ok: true
      value: T
      /** What the assistant noticed beside it. Untrusted text, for a person to read only. */
      remarks: Remark[]
      run: RunRecord
    }
  | { ok: false; error: TaskError; run: RunRecord }

/** Where a started task is. It never holds the answer. */
export type TaskState =
  | { state: 'waiting' | 'running' | 'ready' }
  | { state: 'failed'; error: TaskError }

export type ConnectorSession = {
  /** The connector's own inventory, by tool name (`gmail.search_emails`). */
  tools: Record<string, { inputSchema?: unknown; _meta?: { link_accounts?: unknown } }>
  /** Returns `structuredContent`. Throws Error('connector') on an error or no content. */
  call(tool: string, args: Record<string, unknown>): Promise<unknown>
}

export type ProviderStatus = {
  installed: boolean
  launches: boolean
  signedIn: boolean
  version: string | null
  capabilities: readonly z.infer<typeof Capability>[]
  /** Only for a provider that collects its tasks instead of being started. */
  collector?: {
    signIn: 'confirmed' | 'not confirmed'
    threadSeenAt: number | null
    /** Why a waiting task may not be collected yet, for a person to read. */
    problem: string | null
  }
}

export const Connection = z.enum([
  'connected',
  'not_connected',
  /** Installed by this copy of the app before it changed. */
  'out_of_date',
  /** It is there and turned off. */
  'turned_off',
  /** Another copy of the app installed it. */
  'other_copy',
  /** Another copy installed it, and this copy's main thread works with it. */
  'shared',
  /** The assistant's settings cannot be read, or do not say where the plugin is from. */
  'unknown',
])
/** The plugin that gives the person's main thread the app's own tools. */
export type AppTools = {
  /** Read from the assistant's settings, without starting it. */
  state(): z.infer<typeof Connection>
  /** Only ever on the person's own request. Doing it again changes nothing. */
  connect(): Promise<void>
  disconnect(): Promise<void>
}

/**
 * A task is started, checked and collected in separate calls, so a workflow does the waiting.
 * A task that fails says so in `check` and `collect`; none of these calls throws for it.
 */
export interface Provider {
  readonly id: string
  status(signal: AbortSignal): Promise<ProviderStatus>
  /** What is known to be missing, found without starting anything. */
  blocker?(): Promise<z.infer<typeof Blocker> | null>
  /** Only where the app itself can call the person's connectors, without a model turn. */
  connectors?: <T>(use: (session: ConnectorSession) => Promise<T>) => Promise<T>
  appTools?: AppTools
  /**
   * Leaves a message in the person's main thread, which starts a turn there when the thread is
   * free. `id` is the same for the same message. Absent where the assistant's plugin listens and
   * wakes the thread itself. It throws when the message may not have arrived.
   */
  wakeThread?(thread: string, message: string, id: string): Promise<void>
  /**
   * One attempt under the request's `taskId`. Starting a task again attaches to it while it is
   * open or its answer is not cleared; one that failed or was cleared is asked anew. Work that
   * changes something outside is never asked again once a worker had it.
   */
  start<T>(request: TaskRequest<T>): Promise<void>
  check(taskId: string): Promise<TaskState>
  /** The checked answer, the same every time until `clear`. It ends an unfinished task. */
  collect<T>(taskId: string, schema: z.ZodType<T>): Promise<TaskResult<T>>
  /** Cancels an open task and deletes the text of any other. */
  clear(taskId: string): Promise<void>
}

export const changesOutside = (capability: z.infer<typeof Capability>): boolean =>
  capability === 'browser.act' ||
  capability === 'connector.gmail.send' ||
  capability === 'connector.calendar.write' ||
  capability === 'connector.sheets.write'

/**
 * How many browser tasks may be out at once, over every job and flow. This is the only setting for
 * it: the plugin starts as many browser workers as there are tasks listed.
 */
const browserSeatCount = 1
let seatsForTests: number | null = null
export const browserSeats = () => seatsForTests ?? browserSeatCount
export function setBrowserSeatsForTests(seats: number | null): void {
  seatsForTests = seats
}
export const browserWork: readonly z.infer<typeof Capability>[] = ['browser.read', 'browser.act']
/** Browser work a person waits on: a form to fill or an approved message. It goes before reading. */
export const awaitedWork: z.infer<typeof Capability> = 'browser.act'

/**
 * A browser worker's own reason for stopping before the work was done. `signIn` is a plain sign-in
 * page only, LinkedIn's or the employer's. A limit, a restriction or LinkedIn's own check is
 * `review`, which no other browser may go around. `humanCheck` is a check on an employer's application page that only the person may do,
 * `mayBeSent` a page that may have sent the application, and `closed` a page that says the job takes
 * no more applications. `other` is for what none of these fits, and must say why.
 */
export const BlockReason = z.enum([
  'browser',
  'signIn',
  'workspace',
  'tab',
  'review',
  'fileAccess',
  'humanCheck',
  'mayBeSent',
  'closed',
  'other',
])
/** What the worker would do next. It is advice: the workflow decides, and keeps its own rules. */
export const Advice = z.enum(['otherBrowser', 'signIn', 'closed', 'later', 'askPerson'])
const advice = { next: Advice.optional() }
export const Blocked = z.union([
  z.strictObject({
    blocked: BlockReason.exclude(['other']),
    /** What was wrong, in a few words for the person. */
    why: z.string().optional(),
    ...advice,
  }),
  z.strictObject({ blocked: z.literal('other'), why: z.string().regex(/\S/), ...advice }),
])
type Stop = z.infer<typeof Blocked>

/** For work that is not an employer's form. There an uncovered stop is as careful as `review`. */
export const stopReason = ({ blocked }: Pick<Stop, 'blocked'>) =>
  blocked === 'other' ? 'review' : blocked

/** For an employer's form: an uncovered stop whose advice says which of the known ones it is. */
export const formStop = ({ blocked, next }: Stop) =>
  blocked === 'other' && (next === 'signIn' || next === 'closed') ? next : blocked

/** Whether another browser would not help, as far as the worker can judge. Known stops have a path of their own. */
export const staysHere = ({ blocked, next }: Stop) =>
  ['other', 'review', 'tab'].includes(blocked) && (next === 'later' || next === 'askPerson')
