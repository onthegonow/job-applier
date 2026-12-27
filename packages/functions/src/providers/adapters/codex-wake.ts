import { withAppServer } from './codex-connectors.js'

/**
 * Leaves a message in a thread's own queue, which the ChatGPT app and the app-server beside it
 * share. The app that has the thread open starts a turn with it within about ten seconds, once the
 * thread is free. A thread that is not open gets it when the app opens it next. Nothing here starts
 * a turn. `codex queue` is the documented command for the same thing.
 */
export const wakeThread = (threadId: string, text: string, clientUserMessageId: string) =>
  withAppServer(
    async (rpc) => {
      const { data } = (await rpc('thread/queue/list', { threadId })) as {
        data: { input: { text?: string }[] }[]
      }
      // One is enough for however much is new by the time the thread reads it.
      if (data.some(({ input }) => input.some((part) => part.text === text))) return
      const input = [{ type: 'text', text, text_elements: [] }]
      await rpc('thread/queue/add', { threadId, clientUserMessageId, input })
    },
    { timeoutMs: 25_000 },
  )
