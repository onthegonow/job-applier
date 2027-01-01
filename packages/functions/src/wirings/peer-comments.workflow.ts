import { pikkuWorkflowFunc } from '#pikku/workflow'
import { CommentOnPeersInput, CommentOnPeersResult } from '../job-applier/peer-study.schemas.js'

// The shape in `text-task.workflow.ts`. It follows the reading, after the browser was given back.
// The person's votes and notes are never written here. The comparison follows it by itself.
export const commentOnPeers = pikkuWorkflowFunc({
  description: 'Comment on each example and pick the good ones. The person’s votes win.',
  auth: false,
  input: CommentOnPeersInput,
  output: CommentOnPeersResult,
  func: async (_services, data, { workflow }) => {
    let started = { taskId: '', provider: '' }
    try {
      const wanted = await workflow.do('Look for new examples', 'openPeerComments', data, {
        retries: 2,
        retryDelay: '2s',
      })
      if (!wanted.kept) return { outcome: 'deleted' as const }
      if (wanted.open) {
        const chosen = await workflow.do(
          'Choose the assistant',
          'pickTextProvider',
          {},
          { retries: 0 },
        )
        const ask = { studyId: data.studyId, provider: chosen.provider }
        started = await workflow.do('Ask for the comments', 'startPeerCommentsTask', ask, {
          retries: 10,
          retryDelay: '1s',
        })
        await workflow.do('Wait for the comments', 'waitForTextTask', started, {
          retries: 2,
          retryDelay: '2s',
          compensate: false,
        })
        const limit = await workflow.do('Check for a usage limit', 'checkUsageLimit', started, {
          retries: 2,
          retryDelay: '2s',
        })
        let limited = limit.limited
        let wait = limit.wait
        for (const again of limit.rounds) {
          if (limited) {
            await workflow.sleep(`Wait out the usage limit ${again}`, wait)
            started = await workflow.do(`Ask again ${again}`, 'startPeerCommentsTask', ask, {
              retries: 10,
              retryDelay: '1s',
            })
            await workflow.do(`Wait for the comments again ${again}`, 'waitForTextTask', started, {
              retries: 2,
              retryDelay: '2s',
              compensate: false,
            })
            const next = await workflow.do(
              `Check for a usage limit again ${again}`,
              'checkUsageLimit',
              started,
              { retries: 2, retryDelay: '2s' },
            )
            limited = next.limited
            wait = next.wait
          }
        }
        await workflow.do(
          'Save the comments',
          'savePeerComments',
          { studyId: data.studyId, task: started },
          { retries: 2, retryDelay: '5s' },
        )
        await workflow.do('Clear the task text', 'clearTextTask', started, {
          retries: 2,
          retryDelay: '5s',
        })
      }
      const done = await workflow.do(
        'Settle the comments',
        'settlePeerComments',
        { studyId: data.studyId, problem: null },
        { retries: 2, retryDelay: '2s' },
      )
      if (!done.kept) return { outcome: 'deleted' as const }
    } catch (error) {
      const settled = await workflow.do(
        'Settle the failed comments',
        'settlePeerComments',
        { studyId: data.studyId, problem: (error as { code?: string }).code ?? 'failed' },
        { retries: 2, retryDelay: '2s' },
      )
      if (started.taskId) {
        await workflow.do('Settle the failed task', 'clearTextTask', started, {
          retries: 2,
          retryDelay: '5s',
        })
      }
      if (!settled.kept) return { outcome: 'deleted' as const }
      return { outcome: 'failed' as const }
    }
    await workflow.do('Go on with the comparison', 'continuePeerStudy', data, {
      retries: 2,
      retryDelay: '2s',
    })
    return { outcome: 'done' as const }
  },
})
