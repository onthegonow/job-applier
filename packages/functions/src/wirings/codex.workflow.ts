import { pikkuWorkflowFunc } from '#pikku/workflow'
import { TurnRequest, TurnState } from '../job-applier/codex.schemas.js'

export const dispatchCodex = pikkuWorkflowFunc({
  description: 'Carry one saved request from waiting for its job to a recorded outcome.',
  auth: false,
  input: TurnRequest,
  output: TurnState,
  func: async (_services, data, { workflow }) => {
    const claim = await workflow.waitFor('Wait for this job', {
      check: 'claimAssistantTurn',
      input: data,
      until: (r) => r.turn !== 'wait',
      every: '15s',
      timeout: '1h',
    })
    if (claim.result.turn === 'mine') {
      const turn = {
        jobId: data.jobId,
        requestId: data.requestId,
        attempt: claim.result.attempt ?? 1,
      }
      // A crash skips this catch: Pikku ends the run, and the request's next run settles the turn.
      try {
        const assigned = await workflow.do('Choose the assistant', 'chooseTurnAssistant', turn, {
          retries: 2,
          retryDelay: '2s',
        })
        let started = await workflow.do('Ask the assistant', 'startAssistantTurn', assigned, {
          retries: 0,
        })
        const answer = await workflow.waitFor('Wait for the answer', {
          check: 'checkAssistantTurn',
          input: started,
          until: (r) => r.done,
          every: '15s',
          timeout: '12h',
        })
        if (answer.result.moves)
          await workflow.do(
            'Go on in a signed-in browser',
            'waitForTextTask',
            { taskId: started.requestId, provider: started.provider },
            { retries: 2, retryDelay: '2s', compensate: false },
          )
        // A usage limit is waited out and the request asked again, unless it enters a form:
        // that is asked once, whatever stopped it.
        if (!assigned.once) {
          const task = { taskId: started.requestId, provider: started.provider }
          const limit = await workflow.do('Check for a usage limit', 'checkUsageLimit', task, {
            retries: 2,
            retryDelay: '2s',
          })
          let limited = limit.limited
          let wait = limit.wait
          for (const again of limit.rounds) {
            if (limited) {
              await workflow.sleep(`Wait out the usage limit ${again}`, wait)
              started = await workflow.do(
                `Ask the assistant again ${again}`,
                'startAssistantTurn',
                assigned,
                {
                  retries: 0,
                },
              )
              const answer = await workflow.waitFor(`Wait for the answer again ${again}`, {
                check: 'checkAssistantTurn',
                input: started,
                until: (r) => r.done,
                every: '15s',
                timeout: '12h',
              })
              if (answer.result.moves)
                await workflow.do(
                  `Go on in a signed-in browser again ${again}`,
                  'waitForTextTask',
                  task,
                  { retries: 2, retryDelay: '2s', compensate: false },
                )
              const next = await workflow.do(
                `Check for a usage limit again ${again}`,
                'checkUsageLimit',
                task,
                {
                  retries: 2,
                  retryDelay: '2s',
                },
              )
              limited = next.limited
              wait = next.wait
            }
          }
        }
        // A form that the app's own browser could not do. The same request then goes to the
        // person's and begins again from the start. A human check or a sign-in there is theirs.
        const check = await workflow.do('Look for a human check', 'lookForHumanCheck', started, {
          retries: 2,
          retryDelay: '2s',
        })
        let next = check.next
        for (const round of check.rounds) {
          if (next !== 'none') {
            if (next === 'wait')
              await workflow.waitFor(`Wait for the person ${round}`, {
                check: 'checkPersonReady',
                input: started,
                until: (r) => r.ready,
                every: '15s',
                timeout: '24h',
              })
            started = await workflow.do(
              `Begin again in the person’s browser ${round}`,
              'startAssistantTurn',
              assigned,
              { retries: 0 },
            )
            await workflow.waitFor(`Wait for the person’s browser ${round}`, {
              check: 'checkAssistantTurn',
              input: started,
              until: (r) => r.done,
              every: '15s',
              timeout: '12h',
            })
            const after = await workflow.do(
              `Look for a human check again ${round}`,
              'lookForHumanCheck',
              started,
              { retries: 2, retryDelay: '2s' },
            )
            next = after.next
          }
        }
        // The worker only reports that the page says so. This decides and saves it.
        const closed = await workflow.do('Archive a closed job', 'archiveClosedJob', started, {
          retries: 2,
          retryDelay: '2s',
        })
        if (!closed.archived) {
          await workflow.do('Save the checked result', 'saveAssistantTurn', started, {
            retries: 2,
            retryDelay: '2s',
          })
          // A run of its own, so this one gives the browser back at once.
          await workflow.do('Fill in saved answers', 'fillCapturedForm', data, {
            retries: 2,
            retryDelay: '2s',
          })
        }
      } catch (e) {
        await workflow.do(
          'Settle the failed turn',
          'settleAssistantTurn',
          { ...turn, message: (e as Error).message },
          { retries: 3, retryDelay: '2s' },
        )
      }
    }
    const outcome = await workflow.do('Publish application activity', 'publishCodexOutcome', data, {
      retries: 3,
      retryDelay: '2s',
    })
    if (outcome.state === 'blocked') throw new Error('The request ended as blocked.')
    return outcome
  },
})
