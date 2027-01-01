import { z } from 'zod'
import { Blocker, Connection, ErrorCode } from '../../providers/contract.js'

export const ProviderKey = z.object({ provider: z.string().max(50) })
export const NoProviderInput = z.object({})

/** `check_failed` is a check that ended without a reason of its own. */
export const AssistantProblem = z.enum([
  ...Blocker.options,
  ...ErrorCode.options,
  'wrong_answer',
  'check_failed',
])

/** The message keys that say how to fix an assistant. */
export const AssistantFix = z.enum([
  'provider__fixInstall',
  'provider__fixOpen',
  'provider__fixSignIn',
  'provider__fixPreview',
  'provider__fixPlugin',
  'provider__fixThread',
  'provider__fixOldPlugin',
  'provider__fixListening',
  'provider__fixQuota',
  'provider__fixQuotaUntil',
  'provider__fixTimeout',
  'provider__fixAnswer',
])

export const AssistantView = z.object({
  id: z.string(),
  name: z.string(),
  installed: z.boolean(),
  state: z.enum(['ready', 'checking', 'unchecked', 'problem']),
  problem: AssistantProblem.nullable(),
  /** What to tell the person about the problem. */
  fix: AssistantFix.nullable(),
  /** Epoch milliseconds, when a usage limit's reset time is known. */
  resumeAt: z.number().nullable(),
  download: z.string(),
  icon: z.enum(['chat', 'asterisk']),
  /** What its last task that needed the browser or mail did not have. */
  missing: z.object({ browser: z.boolean(), mail: z.boolean() }),
  wokenBy: z.enum(['heartbeat', 'plugin']),
  threadVariable: z.string(),
  /** Whether it has the app's plugin. Null while the assistant is not installed. */
  tools: Connection.nullable(),
  /**
   * Its main thread runs an outdated copy of the plugin that this app did not install, such as an
   * upload to the person's account. Only the person can replace that one.
   */
  uploaded: z.boolean(),
  thread: z.enum(['chosen', 'declined', 'open']),
  /** The person's answer to letting it use the app's tools without a question, where it can. */
  questions: z
    .object({
      /** Null until the person answers. */
      off: z.boolean().nullable(),
      /** The installed plugin's hook has asked this app about a call, so the answer reaches it. */
      works: z.boolean(),
    })
    .nullable(),
})

/** The chosen main thread, whichever assistant it is in. */
export const MainThreadView = z.object({
  assistant: z.string(),
  name: z.string(),
  wokenBy: z.enum(['heartbeat', 'plugin']),
  /** What wakes it when something waits. With `check`, only its own scheduled check does. */
  wake: z.enum(['plugin', 'message', 'check']),
  /** Epoch milliseconds. Null for a thread chosen before this was kept. */
  boundAt: z.number().nullable(),
  /** When it last asked for updates, or last called the app or listened for work. */
  lastCheck: z.number().nullable(),
  state: z.enum(['checking', 'waiting', 'stale', 'no_heartbeat', 'old_plugin']),
})

export const SetupView = z.object({
  assistants: z.array(AssistantView),
  /** The person's saved choice. */
  chosen: z.string().nullable(),
  mainThread: MainThreadView.nullable(),
  /** The assistant that new work goes to. Null while the person still has to choose. */
  active: z.string().nullable(),
  /** The settings file could not be read, so the choice is asked again. */
  unreadable: z.boolean(),
  /** The assistant the next step is about. */
  about: z.string().nullable(),
  next: z.enum(['install', 'choose', 'check', 'wait', 'fix', 'thread', 'done']),
})

export const SetupInput = z.object({
  choose: z.string().max(50).optional(),
  /** An assistant's ID, or `all` for every installed one that was not checked yet. */
  check: z.string().max(50).optional(),
  /** Do without a main thread for this assistant. */
  withoutThread: z.string().max(50).optional(),
  /** Leave the app without a main thread. */
  releaseThread: z.boolean().optional(),
  /** The person agreed to give this assistant's main thread the app's tools. */
  connect: z.string().max(50).optional(),
  /** Takes them away again. */
  disconnect: z.string().max(50).optional(),
  /** Whether the assistant may use the app's harmless tools without asking the person each time. */
  unasked: z.boolean().optional(),
})

export const AssistantLook = z.object({ problem: Blocker.nullable() })
export const AssistantCheck = z.object({ correct: z.boolean() })

export const TerminalSetupInput = z.object({
  answer: z.string().max(200).optional(),
  thread: z.string().max(100).optional(),
  automation: z.string().max(200).optional(),
  json: z.boolean().optional(),
})
export const TerminalSetup = z.object({
  next: SetupView.shape.next,
  question: z.string(),
  answers: z.array(z.string()),
  chosen: z.string().nullable(),
  assistants: z.array(z.object({ name: z.string(), state: z.string() })),
})
