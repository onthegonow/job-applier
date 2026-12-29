import { pikkuWorkflowFunc } from '#pikku/workflow'
import { StudyRolePeersInput, StudyRolePeersResult } from '../job-applier/peer-study.schemas.js'

// The shape in `text-task.workflow.ts`, once for each part of a study, in the one LinkedIn browser
// that outreach uses too. Each part keeps what it read, so a run that stops loses none of it and
// the next run of the study goes on from there. Every task only reads, so it may be asked again.
// Steps carry IDs and flags. The comments and the comparison
// follow in runs of their own, without the browser.
export const studyRolePeers = pikkuWorkflowFunc({
  description: 'Find and read people who hold a role. Nobody is contacted.',
  auth: false,
  input: StudyRolePeersInput,
  output: StudyRolePeersResult,
  func: async (_services, data, { workflow }) => {
    const run = { studyId: data.studyId, runId: workflow.runId }
    try {
      const browser = await workflow.waitFor('Wait for the browser', {
        check: 'reserveOutreachBrowser',
        input: { runId: workflow.runId },
        until: (r) => r.ready,
        every: '30s',
        timeout: '24h',
      })
      if (browser.timedOut) throw new Error('busy')
      const plan = await workflow.do('Plan the reading', 'planPeerStudy', null, {
        retries: 2,
        retryDelay: '2s',
      })
      let going = true
      let problem: 'sign_in' | 'limit' | 'assistant' | null = null
      for (const part of plan.parts) {
        if (going) {
          const work = { studyId: data.studyId, runId: workflow.runId, part }
          const asked = await workflow.do(`Ask for ${part}`, 'startPeerTask', work, {
            retries: 2,
            retryDelay: '5s',
          })
          going = asked.going
          if (asked.task) {
            let task = asked.task
            await workflow.do(`Wait for ${part}`, 'waitForTextTask', task, {
              retries: 2,
              retryDelay: '2s',
              compensate: false,
            })
            const limit = await workflow.do(
              `Check for a usage limit on ${part}`,
              'checkUsageLimit',
              task,
              { retries: 2, retryDelay: '2s' },
            )
            let limited = limit.limited
            let wait = limit.wait
            for (const again of limit.rounds) {
              if (limited) {
                await workflow.sleep(`Wait out the usage limit on ${part} ${again}`, wait)
                const next = await workflow.do(
                  `Ask again for ${part} ${again}`,
                  'startPeerTask',
                  work,
                  { retries: 2, retryDelay: '5s' },
                )
                limited = false
                if (next.task) {
                  task = next.task
                  await workflow.do(`Wait again for ${part} ${again}`, 'waitForTextTask', task, {
                    retries: 2,
                    retryDelay: '2s',
                    compensate: false,
                  })
                  const now = await workflow.do(
                    `Check again for a usage limit on ${part} ${again}`,
                    'checkUsageLimit',
                    task,
                    { retries: 2, retryDelay: '2s' },
                  )
                  limited = now.limited
                  wait = now.wait
                }
              }
            }
            const saved = await workflow.do(
              `Save ${part}`,
              'savePeerTask',
              { studyId: data.studyId, part, task },
              { retries: 2, retryDelay: '5s' },
            )
            going = saved.going
            problem = saved.problem
            await workflow.do(`Clear the task for ${part}`, 'clearTextTask', task, {
              retries: 2,
              retryDelay: '5s',
            })
          }
        }
      }
      const left = await workflow.do('Give the browser back', 'releasePeerBrowser', run, {
        retries: 2,
        retryDelay: '2s',
      })
      const settled = await workflow.do(
        'Settle the study',
        'settlePeerStudy',
        {
          studyId: data.studyId,
          state: problem ? 'needs_person' : left.enough ? 'ready' : 'failed',
          problem: problem ?? (left.enough ? null : 'too_few'),
        },
        { retries: 2, retryDelay: '2s' },
      )
      if (!settled.kept) return { outcome: 'deleted' as const }
      if (problem) return { outcome: 'needs_person' as const }
      if (!left.enough) return { outcome: 'failed' as const }
      await workflow.do('Go on with the comments', 'continuePeerStudy', data, {
        retries: 2,
        retryDelay: '2s',
      })
      return { outcome: 'ready' as const }
    } catch (error) {
      const left = await workflow.do(
        'Give the browser back after a failure',
        'releasePeerBrowser',
        run,
        { retries: 2, retryDelay: '2s' },
      )
      // Enough people to vote on are a study, also when the rest could not be read.
      await workflow.do(
        'Settle the interrupted study',
        'settlePeerStudy',
        {
          studyId: data.studyId,
          state: left.enough ? 'ready' : 'failed',
          problem: left.enough ? null : 'interrupted',
        },
        { retries: 2, retryDelay: '2s' },
      )
      await workflow.do('Go on with what was read', 'continuePeerStudy', data, {
        retries: 2,
        retryDelay: '2s',
      })
      throw new Error((error as Error).message)
    }
  },
})
