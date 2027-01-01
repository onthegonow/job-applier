import { pikkuWorkflowFunc } from '#pikku/workflow'
import type { SearchStop } from '../job-search/job-search-run.schemas.js'
import { CheckListingsInput, ListingsChecked } from '../job-search/listing-check.schemas.js'

// Each step only reads a page and keeps what it says, so it may run again after a crash. A day has
// one run: a sign-in, a check for robots or a limit ends it, and the next comes the day after.
export const checkListings = pikkuWorkflowFunc({
  description: 'Look whether older jobs in the list can still be applied to.',
  auth: false,
  input: CheckListingsInput,
  output: ListingsChecked,
  func: async (_services, _data, { workflow }) => {
    try {
      const browser = await workflow.waitFor('Wait for the browser', {
        check: 'reserveOutreachBrowser',
        input: { runId: workflow.runId },
        until: (r) => r.ready,
        every: '30s',
        timeout: '12h',
      })
      if (browser.timedOut) throw new Error('The browser was busy all day.')
      const chosen = await workflow.do('Choose the jobs', 'chooseListings', {}, { retries: 2 })
      let stop: SearchStop | null = null
      let checked = 0
      let failed = 0
      for (const jobId of chosen.jobs) {
        if (!stop) {
          try {
            const seen = await workflow.do(
              `Check ${jobId}`,
              'checkListing',
              { runId: workflow.runId, jobId },
              { retries: 1, retryDelay: '10s' },
            )
            stop = seen.stop
            if (seen.result) checked++
          } catch {
            // The others go on. The run still fails at its end, and the job waits for the next day.
            failed++
          }
        }
      }
      if (failed) throw new Error(`${failed} of ${chosen.jobs.length} postings were not read.`)
      await workflow.do(
        'Give the browser back',
        'settleListingChecks',
        { runId: workflow.runId },
        { retries: 2, retryDelay: '2s' },
      )
      return { checked, stop }
    } catch (error) {
      await workflow.do(
        'Give the browser back after a failure',
        'settleListingChecks',
        { runId: workflow.runId },
        { retries: 2, retryDelay: '2s' },
      )
      throw new Error((error as Error).message)
    }
  },
})
