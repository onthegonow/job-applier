// A made-up assistant for browser tasks. Like ChatGPT it finishes in `start`; with `later` it
// waits, like Claude, until the test does the work. It outlives a restart of the app.
import type {
  Provider,
  TaskError,
  TaskRequest,
  TaskState,
} from '../../../src/providers/contract.js'
import { parseAnswer } from '../../../src/providers/parse-answer.js'

type Request = TaskRequest<unknown>
type Task = { request: Request; state: TaskState; answer?: string }

export function browserAssistant(work: (request: Request) => Promise<unknown>, later = false) {
  const tasks = new Map<string, Task>()
  const failed = (code: TaskError['code'], effects: TaskError['effects'] = 'none'): TaskState => ({
    state: 'failed',
    error: { code, message: 'Synthetic', effects },
  })
  const lost = ({ capability }: Request) =>
    capability === 'browser.act' ? failed('unknown_outcome', 'possible') : failed('interrupted')
  const requests: Request[] = []
  async function finish(task: Task, doing = work) {
    task.state = { state: 'running' }
    try {
      const answer = JSON.stringify(await doing(task.request))
      if (task.state.state !== 'running') return
      const parsed = parseAnswer(answer, task.request.schema)
      task.answer = answer
      task.state = parsed.ok ? { state: 'ready' } : failed('invalid_output')
    } catch (error) {
      if (task.state.state !== 'running') return
      // Work may throw the failure the assistant reports, such as a usage limit.
      const reported = error as Partial<TaskError>
      task.state = reported.code ? failed(reported.code, reported.effects) : lost(task.request)
    }
  }
  const provider: Provider = {
    id: 'fake',
    status: () => Promise.reject(new Error('Not asked for')),
    async start(request) {
      const open = tasks.get(request.taskId)
      if (open && open.state.state !== 'failed') return
      const task: Task = { request: request as Request, state: { state: 'waiting' } }
      tasks.set(request.taskId, task)
      requests.push(task.request)
      const { signal } = request
      const cancelled = new Promise<void>((done) => {
        signal.addEventListener('abort', () => {
          if (task.state.state === 'running') task.state = failed('cancelled')
          done()
        })
      })
      if (!later) await Promise.race([finish(task), cancelled])
    },
    check: async (taskId) => tasks.get(taskId)?.state ?? failed('cancelled'),
    async collect(taskId, schema) {
      const task = tasks.get(taskId)
      const run = { taskId, provider: 'fake', model: null, startedAt: 0, durationMs: 0 }
      const state = task?.state ?? failed('cancelled')
      if (state.state === 'failed')
        return { ok: false, error: state.error, run: { ...run, error: state.error.code } }
      const parsed = parseAnswer(task!.answer!, schema)
      if (!parsed.ok) throw new Error(parsed.message)
      return { ok: true, value: parsed.value, run: { ...run, error: null } }
    },
    async clear(taskId) {
      const task = tasks.get(taskId)
      if (task) Object.assign(task, { state: failed('cancelled'), answer: undefined })
    },
  }
  return {
    provider,
    requests,
    task: (taskId: string) => tasks.get(taskId),
    /** Does a waiting task as a desktop worker would. */
    collect: (taskId: string, doing = work) => finish(tasks.get(taskId)!, doing),
    /** The worker that claimed a task is gone. */
    lose(taskId: string) {
      const task = tasks.get(taskId)!
      task.state = lost(task.request)
    },
  }
}

/** A field call as a worker makes it. */
export const field = (request: Request, name: string, input: unknown) =>
  request.steps!.answer({ name, input }) as Promise<{
    number?: number
    attempt?: number
    done?: boolean
    stop?: boolean
    blocked?: string
    action?: { answer: string }
  }>
