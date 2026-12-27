import type { openBrowser } from '../job-applier/storage.js'

type Reply = { id?: number; result?: unknown; error?: { message: string } }
type Event = {
  method: string
  params: Record<string, unknown>
  sessionId?: string
}

/**
 * Speaks the DevTools protocol with one browser over two pipes. Only this process holds them, so
 * no other program can drive the signed-in browser, and the browser quits when this process ends.
 */
export function browserConnection(
  child: ReturnType<typeof openBrowser>,
  heard: (event: Event) => void,
) {
  const waiting = new Map<number, (reply: Reply) => void>()
  const [, , , requests, replies] = child.stdio
  let last = 0
  let open = true
  let rest = ''
  let gone = () => {}
  const ended = new Promise<void>((resolve) => (gone = resolve))
  const end = () => {
    open = false
    for (const settle of waiting.values()) settle({ error: { message: 'closed' } })
    waiting.clear()
  }
  for (const event of ['exit', 'error'])
    child.once(event, () => {
      end()
      gone()
    })
  requests.on('error', end)
  replies.setEncoding('utf8')
  replies.on('data', (text: string) => {
    const messages = (rest + text).split('\0')
    rest = messages.pop() ?? ''
    for (const message of messages) {
      const parsed = JSON.parse(message) as Reply & Event
      if (parsed.id === undefined) heard(parsed)
      else {
        waiting.get(parsed.id)?.(parsed)
        waiting.delete(parsed.id)
      }
    }
  })
  return {
    isOpen: () => open,
    /** Settles when the browser has quit and its folder is free again. */
    ended,
    /** The browser quits only once nobody holds its pipes. */
    hangUp() {
      requests.end()
      replies.destroy()
    },
    /** For a browser that does not quit when it is asked to. */
    kill: () => child.kill(),
    /** Throws when the browser refuses, has quit or does not answer in time. */
    send<T = Record<string, never>>(
      method: string,
      params: Record<string, unknown> = {},
      sessionId?: string,
    ): Promise<T> {
      return new Promise((resolve, reject) => {
        if (!open) return reject(new Error('closed'))
        const id = ++last
        const late = AbortSignal.timeout(30_000)
        const settle = ({ error, result }: Reply) => {
          late.removeEventListener('abort', expire)
          if (error) reject(new Error(error.message))
          else resolve(result as T)
        }
        const expire = () => {
          waiting.delete(id)
          settle({ error: { message: 'timeout' } })
        }
        late.addEventListener('abort', expire)
        waiting.set(id, settle)
        requests.write(JSON.stringify({ id, method, params, sessionId }) + '\0')
      })
    },
  }
}
export type BrowserConnection = ReturnType<typeof browserConnection>
