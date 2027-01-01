import { pikkuWorkflowFunc } from '#pikku/workflow'
import { ReadingInput, WhoHiresRead } from '../employers/employers.schemas.js'

// The shape in `text-task.workflow.ts`, in turns. Each turn reads a few postings, and one is asked
// again after a usage limit. The run ends when none is left, so it also takes in new ones.
export const readWhoHires = pikkuWorkflowFunc({
  description:
    'Read in each saved posting whether its company hires for itself or only posts for somebody else.',
  auth: false,
  input: ReadingInput,
  output: WhoHiresRead,
  func: async (_services, _data, { workflow }) => {
    const chosen = await workflow.do(
      'Choose the assistant',
      'pickTextProvider',
      {},
      { retries: 2, retryDelay: '2s' },
    )
    let started = { taskId: '', provider: chosen.provider }
    let read = 0
    let done = false
    let limited = false
    let wait = '0s'
    const turns = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
    try {
      for (const turn of turns) {
        if (!done) {
          if (limited) await workflow.sleep(`Wait out the usage limit ${turn}`, wait)
          const next = await workflow.do(
            `Choose the postings ${turn}`,
            'chooseJobsToRead',
            {},
            { retries: 2, retryDelay: '5s' },
          )
          if (next.jobIds.length === 0) {
            done = true
            limited = false
          } else {
            const asked = await workflow.do(
              `Ask who hires ${turn}`,
              'askWhoHires',
              { jobIds: next.jobIds, provider: chosen.provider },
              { retries: 10, retryDelay: '1s' },
            )
            started = asked.task
            await workflow.do(`Wait for the answer ${turn}`, 'waitForTextTask', started, {
              retries: 2,
              retryDelay: '2s',
              compensate: false,
            })
            const limit = await workflow.do(
              `Check for a usage limit ${turn}`,
              'checkUsageLimit',
              started,
              { retries: 2, retryDelay: '2s' },
            )
            limited = limit.limited
            wait = limit.wait
            if (!limited) {
              // Throws the task's own reason, or a timeout when it is still open.
              const saved = await workflow.do(
                `Check the answer and save ${turn}`,
                'saveWhoHiresRead',
                { jobIds: next.jobIds, task: started },
                { retries: 2, retryDelay: '5s' },
              )
              if (saved.read === 0) throw new Error('The assistant left out all of the jobs.')
              read += saved.read
              await workflow.do(`Clear the task text ${turn}`, 'clearTextTask', started, {
                retries: 2,
                retryDelay: '5s',
              })
            }
          }
        }
      }
      if (limited) throw new Error('The assistant’s usage limit has not ended. Try again later.')
      return { read }
    } catch (error) {
      if (started.taskId)
        await workflow.do('Settle the failed task', 'clearTextTask', started, {
          retries: 2,
          retryDelay: '5s',
        })
      throw new Error((error as Error).message)
    }
  },
})
