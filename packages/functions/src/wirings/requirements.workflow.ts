import { pikkuWorkflowFunc } from '#pikku/workflow'
import { ComparisonJob, ComparisonSaved } from '../learning/learning.schemas.js'
import { ExtractionSaved, PostingVersion } from '../job-applier/requirement.schemas.js'

// The shape in `text-task.workflow.ts`, in turns: a turn is asked again after a usage limit, and
// once after an answer that does not hold against the posting.
export const extractRequirements = pikkuWorkflowFunc({
  description: 'Read the requirements of a job from its saved posting.',
  auth: false,
  input: PostingVersion,
  output: ExtractionSaved,
  func: async (_services, data, { workflow }) => {
    const chosen = await workflow.do(
      'Choose the assistant',
      'pickTextProvider',
      {},
      { retries: 2, retryDelay: '2s' },
    )
    let started = { taskId: '', provider: chosen.provider }
    let saved = { count: 0, refused: '' as string | null }
    let done = false
    let refused = false
    let limited = false
    let wait = '0s'
    const turns = [1, 2, 3, 4, 5, 6]
    try {
      for (const turn of turns) {
        if (!done) {
          if (limited) await workflow.sleep(`Wait out the usage limit ${turn}`, wait)
          started = await workflow.do(
            `Ask for the requirements ${turn}`,
            'startExtractionTask',
            {
              jobId: data.jobId,
              sourceHash: data.sourceHash,
              provider: chosen.provider,
              again: refused,
            },
            { retries: 10, retryDelay: '1s' },
          )
          await workflow.do(`Wait for the requirements ${turn}`, 'waitForTextTask', started, {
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
            saved = await workflow.do(
              `Check the requirements and save ${turn}`,
              'saveExtractedRequirements',
              {
                jobId: data.jobId,
                sourceHash: data.sourceHash,
                task: started,
                last: refused,
              },
              { retries: 2, retryDelay: '5s' },
            )
            await workflow.do(`Clear the task text ${turn}`, 'clearTextTask', started, {
              retries: 2,
              retryDelay: '5s',
            })
            // A second answer that does not hold ends the run.
            done = !saved.refused || refused
            refused = true
          }
        }
      }
      if (limited) throw new Error('The assistant’s usage limit has not ended. Try again later.')
      if (saved.refused) throw new Error(saved.refused)
      if (saved.count) {
        await workflow.do(
          'Check the résumé against them',
          'checkResumeOnce',
          { jobId: data.jobId },
          { retries: 2, retryDelay: '5s' },
        )
        // A run of its own, so the requirements are there to use at once.
        try {
          await workflow.do(
            'Have them compared with earlier ones',
            'askForComparison',
            { jobId: data.jobId },
            { retries: 2, retryDelay: '5s' },
          )
        } catch {
          // The failed step says why. The schedule asks again.
        }
      }
      return saved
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

// One turn is one call. A long list takes several, and a turn is asked again after a usage limit.
// The run ends when a turn finds nothing left, so it also takes in what was approved meanwhile.
export const compareRequirements = pikkuWorkflowFunc({
  description:
    'Decide which requirements of a job are the same as, or overlap with, those that approved wording was matched to.',
  auth: false,
  input: ComparisonJob,
  output: ComparisonSaved,
  func: async (_services, data, { workflow }) => {
    const chosen = await workflow.do(
      'Choose the assistant',
      'pickTextProvider',
      {},
      { retries: 2, retryDelay: '2s' },
    )
    let started = { taskId: '', provider: chosen.provider }
    let found = 0
    let done = false
    let limited = false
    let wait = '0s'
    const turns = [1, 2, 3, 4, 5, 6, 7, 8]
    try {
      for (const turn of turns) {
        if (!done) {
          if (limited) await workflow.sleep(`Wait out the usage limit ${turn}`, wait)
          const question = await workflow.do(
            `Choose what to compare ${turn}`,
            'chooseComparison',
            { jobId: data.jobId },
            { retries: 2, retryDelay: '5s' },
          )
          if (question.requirements.length === 0) {
            done = true
            limited = false
          } else {
            started = await workflow.do(
              `Ask which are alike ${turn}`,
              'startComparisonTask',
              { question, provider: chosen.provider },
              { retries: 10, retryDelay: '1s' },
            )
            await workflow.do(`Wait for the comparison ${turn}`, 'waitForTextTask', started, {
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
                `Check the comparison and save ${turn}`,
                'saveRequirementComparison',
                { question, task: started },
                { retries: 2, retryDelay: '5s' },
              )
              found += saved.found
              await workflow.do(`Clear the task text ${turn}`, 'clearTextTask', started, {
                retries: 2,
                retryDelay: '5s',
              })
            }
          }
        }
      }
      if (limited) throw new Error('The assistant’s usage limit has not ended. Try again later.')
      return { found }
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
