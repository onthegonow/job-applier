import { createInterface } from 'node:readline'
import { z } from 'zod'
import { idleWarningMs } from '../../job-applier/fill-progress.js'
import { archiveCodexThread, openCodex } from './codex-program.js'
import { awakeDeadline } from '../../lib/awake.js'
import { failureOf, resetTime, type Failure } from './app-server-errors.js'
import { serversOff, withoutOurTools } from './codex-servers.js'
import { isolatedThread, reportsToolUse, signedOut } from './isolation.js'

/** The message is a safe reason. The other fields come from structured app-server fields. */
export class ActionError extends Error {
  readonly code: Failure['code']
  readonly resumeAt: number | undefined
  readonly effects: Failure['effects']
  readonly unreachable: boolean
  constructor(reason: string, failure: Failure = {}) {
    super(reason)
    this.code = failure.code
    this.resumeAt = failure.resumeAt
    this.effects = failure.effects
    this.unreachable = !!failure.unreachable
  }
}
export type Session = {
  root: string
  name: string
  threadId?: string
  prompt: string
  effort?: 'medium' | 'high'
  requestId: string
  timeoutMs: number
  signal: AbortSignal
  ready: (threadId: string) => Promise<void>
  /** Called just before the model is asked. A failure after it may have had effects. */
  asked?: () => void
  /** An ephemeral thread with no tools, apps or connectors. */
  isolated?: { instructions: string }
  browser?: BrowserHalf
}

/** What only a browser turn has. */
export type BrowserHalf = {
  options: Record<string, unknown> & { config: Record<string, unknown> }
  /** The person's MCP servers this work needs. Every other one is off for the turn. */
  servers: readonly string[]
  tools: readonly { name: string; description: string; inputSchema: object }[]
  call: (name: string, input: unknown) => Promise<unknown>
  /** Throws when the work is no longer wanted. Without it no browser access is granted. */
  allow?: () => Promise<void>
  permits: (params: unknown, threadId: string, turnId: string) => boolean
  issue: (item: ToolItem) => string | undefined
  acted?: (issue?: string) => Promise<void>
  /** Warn, then stop, a turn that fills in fields and has stalled. */
  fields: boolean
}
export type ToolItem = {
  status: string
  error?: { message?: string }
  result?: { isError?: boolean; content?: { type: string; text?: string }[] }
}

export function steeringReplies() {
  const pending = new Set<number>()
  return {
    add: (id: number) => pending.add(id),
    consume: (id: number, method?: string) => method === undefined && pending.delete(id),
  }
}

// A new stdio connection for each turn. The durable per-job thread is resumed by ID.
export async function runTurn(input: Session): Promise<unknown> {
  const { browser, isolated } = input
  const child = openCodex(input.root)
  child.stderr.resume()
  const lines = createInterface({ input: child.stdout })
  const iterator = lines[Symbol.asyncIterator]()
  let ownedThread: string | undefined
  let id = 0,
    stopped = false
  let turnThread: string | undefined, turnId: string | undefined
  let timedOut = false
  let missing = false
  const stop = () => {
    stopped = true
    child.kill()
    lines.close()
  }
  const deadline = awakeDeadline(input.timeoutMs, () => {
    timedOut = true
    stop()
  })
  const pendingSteers = steeringReplies()
  let watchdog: ReturnType<typeof setInterval> | undefined
  let lastAction = Date.now(),
    warned = false
  const activity = () => {
    lastAction = Date.now()
    warned = false
  }
  input.signal.addEventListener('abort', stop)
  child.on('error', (error: NodeJS.ErrnoException) => {
    missing = error.code === 'ENOENT'
    stop()
  })
  child.stdin.on('error', stop)
  function send(msg: unknown) {
    if (stopped || input.signal.aborted) throw new ActionError('interrupted')
    child.stdin.write(JSON.stringify(msg) + '\n')
  }
  const next = async () => {
    const line = await iterator.next()
    if (line.done || stopped || input.signal.aborted) throw new ActionError('interrupted')
    const msg = JSON.parse(line.value)
    // Checked on every read: an item can arrive before the turn is acknowledged.
    if (isolated && reportsToolUse(msg)) {
      const stopTurn = { threadId: turnThread, turnId: turnId ?? msg.params.turnId }
      send({ id: ++id, method: 'turn/interrupt', params: stopTurn })
      throw new ActionError('tool', { effects: 'possible' })
    }
    return msg
  }
  async function request(
    method: string,
    params: unknown,
    retry = 0,
  ): Promise<{ thread: { id: string }; turn: { id: string }; isolatedDynamicTools?: boolean }> {
    send({ id: ++id, method, params })
    while (true) {
      const msg = await next()
      if (msg.method && msg.id != null) throw new ActionError('permission')
      if (msg.id !== id) continue
      // Only reopen a saved per-job thread when Codex explicitly reports it archived.
      if (
        method === 'thread/resume' &&
        !ownedThread &&
        input.threadId &&
        /session .* is archived/i.test(msg.error?.message ?? '')
      ) {
        const threadId = z.string().uuid().parse(input.threadId)
        await request('thread/unarchive', { threadId })
        ownedThread = isolated ? undefined : threadId
        return request(method, params, retry)
      }
      // A just-finished local writer can take a moment to release the thread.
      // Retry the attach only, never replay a turn or take over an active writer.
      if (
        method === 'thread/resume' &&
        retry < 5 &&
        /already has an active writer/.test(msg.error?.message ?? '')
      ) {
        // pikku-allow-timer: Wait for the local writer lock before reattaching to the same turn.
        await new Promise((resolve) => setTimeout(resolve, 300 * (retry + 1)))
        return request(method, params, retry + 1)
      }
      if (msg.error) throw new ActionError('connection')
      return msg.result
    }
  }
  try {
    await request('initialize', {
      clientInfo: { name: 'job_applier', version: '1.0.0' },
      capabilities: { experimentalApi: true },
    })
    send({ method: 'initialized' })
    // A signed-out host still starts threads, so ask before doing any work.
    const account = await request('account/read', { refreshToken: false }).catch(() => undefined)
    if (signedOut(account)) throw new ActionError('connection', { code: 'signed_out' })
    const options = isolated
      ? isolatedThread(input.root, isolated.instructions)
      : browser && {
          ...browser.options,
          config: {
            ...browser.options.config,
            mcp_servers: await serversOff(request, browser.servers),
          },
        }
    const result = input.threadId
      ? await request('thread/resume', { ...options, threadId: input.threadId, excludeTurns: true })
      : await request('thread/start', {
          ...options,
          ...(browser && {
            dynamicTools: browser.tools.map((tool) => ({ type: 'function', ...tool })),
          }),
        })
    const threadId = z.string().uuid().parse(result.thread.id)
    if (input.threadId && input.threadId !== threadId) throw new ActionError('connection')
    ownedThread = isolated ? undefined : threadId
    if (isolated && result.isolatedDynamicTools !== true) throw new ActionError('unavailable')
    // Asked for each turn: what a page says must never reach the app's own tools.
    if (!isolated && !(await withoutOurTools(request, threadId)))
      throw new ActionError('unavailable')
    turnThread = threadId
    await input.ready(threadId)
    input.asked?.()
    const { turn } = await request('turn/start', {
      threadId,
      clientUserMessageId: input.requestId,
      input: [{ type: 'text', text: input.prompt, text_elements: [] }],
      effort: input.effort ?? 'medium',
    })
    turnId = turn.id
    if (browser?.fields) {
      activity()
      // pikku-allow-timer: Monitor the awaited form session for stalls until its finally block clears the watchdog.
      watchdog = setInterval(() => {
        if (stopped || input.signal.aborted) return
        const elapsed = Date.now() - lastAction
        if (elapsed > 120000) return stop()
        if (elapsed < idleWarningMs || warned) return
        warned = true
        const steerId = ++id
        pendingSteers.add(steerId)
        send({
          id: steerId,
          method: 'turn/steer',
          params: {
            threadId,
            expectedTurnId: turn.id,
            input: [
              {
                type: 'text',
                text: 'No browser or field activity for 30 seconds. Diagnose the last error. Inspect the current field without repeating a write. If it is correct report existing. Otherwise report error with the issue code and follow the new assignment. Use smaller calls after interaction limits. Never advance or submit.',
                text_elements: [],
              },
            ],
          },
        })
      }, 1000)
    }
    let answer = ''
    while (true) {
      const { id: call, method, params } = await next()
      if (call != null) {
        // A watchdog reply is JSON-RPC response traffic, never a permission request.
        if (pendingSteers.consume(call, method)) continue
        if (
          method === 'mcpServer/elicitation/request' &&
          browser?.allow &&
          browser.permits(params, threadId, turn.id)
        ) {
          await browser.allow()
          send({ id: call, result: { action: 'accept', content: {}, _meta: null } })
          continue
        }
        if (
          method !== 'item/tool/call' ||
          params.threadId !== threadId ||
          params.turnId !== turn.id
        )
          throw new ActionError('permission')
        if (!browser) throw new ActionError('permission')
        const answers = await browser.call(params.tool, params.arguments)
        activity()
        send({
          id: call,
          result: {
            success: true,
            contentItems: [{ type: 'inputText', text: JSON.stringify(answers) }],
          },
        })
        continue
      }
      if (params?.threadId !== threadId) continue
      if (
        browser?.acted &&
        params.turnId === turn.id &&
        method === 'item/completed' &&
        params.item.type === 'mcpToolCall' &&
        params.item.server === 'cua_repl'
      ) {
        const issue = browser.issue(params.item)
        activity()
        await browser.acted(issue)
      }
      if (
        method === 'item/completed' &&
        params.turnId === turn.id &&
        params.item.type === 'agentMessage'
      )
        answer = params.item.text
      if (method === 'turn/completed' && params.turn.id === turn.id) {
        if (params.turn.status !== 'completed') {
          const failure = failureOf(params.turn.error)
          if (failure.code === 'quota')
            failure.resumeAt = resetTime(
              await request('account/rateLimits/read', undefined).catch(() => undefined),
            )
          throw new ActionError('connection', failure)
        }
        if (!input.threadId && !isolated)
          await request('thread/name/set', { threadId, name: input.name }).catch(() => undefined)
        await request('thread/unsubscribe', { threadId }).catch(() => undefined)
        let data
        try {
          data = JSON.parse(answer.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/g, ''))
        } catch {
          throw new ActionError('response')
        }
        return data as unknown
      }
    }
  } catch (error) {
    // Nothing ran, so there is nothing to check before trying again.
    if (missing) throw new ActionError('missing')
    // A reported limit or sign-out stands, even if the deadline passed while reading it.
    const failure = error instanceof ActionError ? error : undefined
    if (failure?.code) throw error
    const cutOff = timedOut || ['connection', 'interrupted'].includes(failure?.message ?? '')
    if (cutOff && !failure?.effects && !input.signal.aborted && deadline.slept())
      throw new ActionError('connection', { unreachable: true })
    if (timedOut) throw new ActionError('timeout')
    throw error
  } finally {
    deadline.clear()
    clearInterval(watchdog)
    input.signal.removeEventListener('abort', stop)
    lines.close()
    await closeWorker(child)
    if (ownedThread) await archiveCodexThread(input.root, ownedThread)
  }
}

export async function closeWorker(child: ReturnType<typeof openCodex>) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return
  await new Promise<void>((resolve) => {
    // pikku-allow-timer: Hard stop only this owned stdio child if normal shutdown stalls.
    const force = setTimeout(() => {
      child.kill('SIGKILL')
      resolve()
    }, 1500)
    child.once('exit', () => {
      clearTimeout(force)
      resolve()
    })
    child.stdin.end()
  })
}
