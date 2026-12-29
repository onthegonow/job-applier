import { pikkuWorkflowFunc } from '#pikku/workflow'
import { SearchForJobsInput, SearchForJobsResult } from '../job-search/job-search-run.schemas.js'

// Every step only reads LinkedIn or saves a job under its own number, so each may run again after a
// crash. A step that keeps failing costs its own place or listing and nothing else. A run that is
// cut off for good is taken up by `recoverJobSearch`.
export const searchForJobs = pikkuWorkflowFunc({
  description: 'Search LinkedIn for new jobs in each place and add them to the tracker.',
  auth: false,
  input: SearchForJobsInput,
  output: SearchForJobsResult,
  func: async (_services, data, { workflow }) => {
    try {
      const browser = await workflow.waitFor('Wait for the browser', {
        check: 'reserveOutreachBrowser',
        input: { runId: workflow.runId },
        until: (r) => r.ready,
        every: '30s',
        timeout: '24h',
      })
      if (browser.timedOut) throw new Error('busy')
      const plan = await workflow.do(
        'Plan the search',
        'planJobSearch',
        { runId: workflow.runId, places: data.places },
        { retries: 2, retryDelay: '2s' },
      )
      let stop: 'sign_in' | 'limit' | 'browser' | null = null
      let unclear = false
      let saved = false
      let broken = false
      for (const area of plan.places) {
        if (!stop && !broken) {
          try {
            let found = await workflow.do(
              `Look up ${area.place}`,
              'findSearchPlace',
              { runId: workflow.runId, place: area.place },
              { retries: 2, retryDelay: '10s' },
            )
            if (found.elsewhere) {
              const task = await workflow.do(
                `Ask for ${area.place}`,
                'askSearchBrowser',
                { kind: 'place', runId: workflow.runId, place: area.place },
                { retries: 2, retryDelay: '5s' },
              )
              await workflow.do(`Wait for ${area.place}`, 'waitForTextTask', task, {
                retries: 2,
                retryDelay: '2s',
                compensate: false,
              })
              found = await workflow.do(
                `Take ${area.place}`,
                'findSearchPlace',
                { runId: workflow.runId, place: area.place, task },
                { retries: 2, retryDelay: '10s' },
              )
              await workflow.do(`Clear the task for ${area.place}`, 'clearTextTask', task, {
                retries: 2,
                retryDelay: '5s',
              })
            }
            stop = found.stop
            if (found.problem) unclear = true
            if (found.name && found.geoId) {
              const opened = area.opened.map((id) => id)
              const added = area.added.map((id) => id)
              for (const search of area.searches) {
                if (!stop && !broken) {
                  let results = await workflow.do(
                    `Read ${search.id}`,
                    'searchJobPlace',
                    {
                      runId: workflow.runId,
                      place: area.place,
                      name: found.name,
                      geoId: found.geoId,
                      words: search.words,
                      limit: data.limit,
                      opened,
                      added,
                    },
                    { retries: 2, retryDelay: '10s' },
                  )
                  if (results.elsewhere) {
                    const task = await workflow.do(
                      `Ask for ${search.id}`,
                      'askSearchBrowser',
                      {
                        kind: 'results',
                        runId: workflow.runId,
                        place: area.place,
                        words: search.words,
                        geoId: found.geoId,
                      },
                      { retries: 2, retryDelay: '5s' },
                    )
                    await workflow.do(`Wait for ${search.id}`, 'waitForTextTask', task, {
                      retries: 2,
                      retryDelay: '2s',
                      compensate: false,
                    })
                    results = await workflow.do(
                      `Take ${search.id}`,
                      'searchJobPlace',
                      {
                        runId: workflow.runId,
                        place: area.place,
                        name: found.name,
                        geoId: found.geoId,
                        words: search.words,
                        limit: data.limit,
                        opened,
                        added,
                        task,
                      },
                      { retries: 2, retryDelay: '10s' },
                    )
                    await workflow.do(`Clear the task for ${search.id}`, 'clearTextTask', task, {
                      retries: 2,
                      retryDelay: '5s',
                    })
                  }
                  stop = results.stop
                  for (const job of results.open) {
                    if (!stop && !broken) {
                      opened.push(job.jobId)
                      let ready = false
                      try {
                        let listing = await workflow.do(
                          `Open ${job.jobId} in ${area.place}`,
                          'openSearchedJob',
                          { runId: workflow.runId, place: area.place, name: found.name, job },
                          { retries: 2, retryDelay: '10s' },
                        )
                        if (listing.elsewhere) {
                          const task = await workflow.do(
                            `Ask for ${job.jobId} in ${area.place}`,
                            'askSearchBrowser',
                            { kind: 'job', runId: workflow.runId, place: area.place, job },
                            { retries: 2, retryDelay: '5s' },
                          )
                          await workflow.do(
                            `Wait for ${job.jobId} in ${area.place}`,
                            'waitForTextTask',
                            task,
                            {
                              retries: 2,
                              retryDelay: '2s',
                              compensate: false,
                            },
                          )
                          listing = await workflow.do(
                            `Take ${job.jobId} in ${area.place}`,
                            'openSearchedJob',
                            {
                              runId: workflow.runId,
                              place: area.place,
                              name: found.name,
                              job,
                              task,
                            },
                            { retries: 2, retryDelay: '10s' },
                          )
                          await workflow.do(
                            `Clear the task for ${job.jobId} in ${area.place}`,
                            'clearTextTask',
                            task,
                            {
                              retries: 2,
                              retryDelay: '5s',
                            },
                          )
                        }
                        stop = listing.stop
                        if (listing.found) {
                          ready = true
                          await workflow.do(
                            `Save ${job.jobId} in ${area.place}`,
                            'saveSearchedJob',
                            { place: area.place, job, found: listing.found },
                            { retries: 2, retryDelay: '2s' },
                          )
                          saved = true
                          added.push(job.jobId)
                        }
                      } catch {
                        // The run's own history says which listing failed. The others go on, unless
                        // the app cannot save at all: then none is opened for nothing.
                        if (ready && !saved) broken = true
                      }
                    }
                  }
                }
              }
            }
          } catch {
            // The same for a place.
          }
        }
      }
      if (broken) throw new Error('Job Applier could not save the first job it found.')
      await workflow.do(
        'Settle the search',
        'settleJobSearch',
        { runId: workflow.runId, stop },
        { retries: 2, retryDelay: '2s' },
      )
      return { outcome: stop || unclear ? ('needs_person' as const) : ('done' as const), stop }
    } catch (error) {
      await workflow.do(
        'Settle the failed search',
        'settleJobSearch',
        { runId: workflow.runId, stop: null },
        { retries: 2, retryDelay: '2s' },
      )
      throw new Error((error as Error).message)
    }
  },
})
