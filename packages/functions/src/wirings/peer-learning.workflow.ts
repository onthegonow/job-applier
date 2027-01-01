import { pikkuWorkflowFunc } from '#pikku/workflow'
import { LearnFromPeersInput, LearnFromPeersResult } from '../job-applier/peer-study.schemas.js'

// The shape in `text-task.workflow.ts`. It follows the comments and every change of a pick, and first
// waits until the person has stopped changing votes. What it finds waits on its rows, and every
// résumé preference among it is switched off. Picks that change while it asks make another run due.
export const learnFromPeers = pikkuWorkflowFunc({
  description: 'Compare the picked examples with the person’s own profile. Nothing is applied.',
  auth: false,
  input: LearnFromPeersInput,
  output: LearnFromPeersResult,
  func: async (_services, data, { workflow }) => {
    let started = { taskId: '', provider: '' }
    try {
      let opened = await workflow.do('Look at the picks', 'openPeerPicks', data, {
        retries: 2,
        retryDelay: '2s',
      })
      for (const round of opened.rounds) {
        if (!opened.settled) {
          await workflow.sleep(`Let the votes settle ${round}`, '30s')
          opened = await workflow.do(`Look at the picks again ${round}`, 'openPeerPicks', data, {
            retries: 2,
            retryDelay: '2s',
          })
        }
      }
      if (!opened.kept) return { outcome: 'deleted' as const }
      if (opened.problem) {
        const stopped = await workflow.do(
          'Say why nothing was learned',
          'settlePeerLearning',
          { studyId: data.studyId, problem: opened.problem },
          { retries: 2, retryDelay: '2s' },
        )
        if (!stopped.kept) return { outcome: 'deleted' as const }
        return { outcome: 'failed' as const }
      }
      if (opened.learned) {
        await workflow.do(
          'Keep what was found before',
          'settlePeerLearning',
          { studyId: data.studyId, problem: null },
          { retries: 2, retryDelay: '2s' },
        )
        return { outcome: 'done' as const }
      }
      const chosen = await workflow.do(
        'Choose the assistant',
        'pickTextProvider',
        {},
        { retries: 0 },
      )
      const ask = { studyId: data.studyId, provider: chosen.provider }
      started = await workflow.do('Ask what they do well', 'startPeerLearningTask', ask, {
        retries: 10,
        retryDelay: '1s',
      })
      await workflow.do('Wait for the suggestions', 'waitForTextTask', started, {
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
          started = await workflow.do(`Ask again ${again}`, 'startPeerLearningTask', ask, {
            retries: 10,
            retryDelay: '1s',
          })
          await workflow.do(`Wait for the suggestions again ${again}`, 'waitForTextTask', started, {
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
      // Throws the task's own reason, or a timeout when it is still open.
      const saved = await workflow.do(
        'Save the suggestions',
        'savePeerLearning',
        { studyId: data.studyId, picks: opened.picks, mark: opened.mark, task: started },
        { retries: 2, retryDelay: '5s' },
      )
      await workflow.do('Clear the task text', 'clearTextTask', started, {
        retries: 2,
        retryDelay: '5s',
      })
      if (!saved.kept) return { outcome: 'deleted' as const }
      const done = await workflow.do(
        'Settle the learning',
        'settlePeerLearning',
        { studyId: data.studyId, problem: null },
        { retries: 2, retryDelay: '2s' },
      )
      if (!done.kept) return { outcome: 'deleted' as const }
      return { outcome: 'done' as const }
    } catch (error) {
      const settled = await workflow.do(
        'Settle the failed learning',
        'settlePeerLearning',
        {
          studyId: data.studyId,
          problem: (error as { code?: string }).code ?? 'failed',
        },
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
  },
})
