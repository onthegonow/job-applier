import { pikkuWorkflowFunc } from '#pikku/workflow'
import { MailboxesFound, MailboxLookup } from '../mail/mail.schemas.js'

// The shape in `text-task.workflow.ts`. The person waits on the page, so a usage limit ends it with
// that reason and they ask again. The run keeps hashes and a count, never an address.
export const lookUpMailboxes = pikkuWorkflowFunc({
  description: 'Find which mailboxes the assistant can read. Nothing is chosen or checked.',
  auth: false,
  input: MailboxLookup,
  output: MailboxesFound,
  func: async (_services, data, { workflow }) => {
    const asked = await workflow.do('Ask for the mailboxes', 'askForMailboxes', data, {
      retries: 2,
      retryDelay: '5s',
    })
    if (!asked.asked) return asked.found
    const task = { taskId: asked.taskId, provider: asked.provider }
    try {
      await workflow.do(
        'Wait for the mailboxes',
        'waitForTextTask',
        { taskId: asked.taskId, provider: asked.provider, within: '15min' },
        { retries: 2, retryDelay: '2s', compensate: false },
      )
      const found = await workflow.do('Save the mailboxes', 'saveMailboxes', task, {
        retries: 2,
        retryDelay: '5s',
      })
      await workflow.do('Clear the task text', 'clearTextTask', task, {
        retries: 2,
        retryDelay: '5s',
      })
      return found
    } catch (error) {
      await workflow.do('Settle the failed task', 'clearTextTask', task, {
        retries: 2,
        retryDelay: '5s',
      })
      throw new Error((error as Error).message)
    }
  },
})
