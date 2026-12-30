import { pikkuWorkflowFunc } from '#pikku/workflow'
import {
  AskClinicsInput,
  FindClinicsInput,
  FindClinicsResult,
} from '../health-outreach/find-clinics.schemas.js'
import { StartedTextTask } from '../schemas/assistant/text-task.schemas.js'

// The shape in `text-task.workflow.ts` without its save, which differs for each part of the search.
// The task belongs to the search, so its answer outlasts this run.
export const askForClinics = pikkuWorkflowFunc({
  description: 'Ask for one part of a search for clinics and wait for the answer.',
  auth: false,
  input: AskClinicsInput,
  output: StartedTextTask,
  func: async (_services, data, { workflow }) => {
    let task = await workflow.do('Ask', 'askAboutClinics', data, {
      retries: 2,
      retryDelay: '5s',
    })
    await workflow.do('Wait for the answer', 'waitForTextTask', task, {
      retries: 2,
      retryDelay: '2s',
      compensate: false,
    })
    const limit = await workflow.do('Check for a usage limit', 'checkUsageLimit', task, {
      retries: 2,
      retryDelay: '2s',
    })
    let limited = limit.limited
    let wait = limit.wait
    for (const again of limit.rounds) {
      if (limited) {
        await workflow.sleep(`Wait out the usage limit ${again}`, wait)
        task = await workflow.do(`Ask again ${again}`, 'askAboutClinics', data, {
          retries: 2,
          retryDelay: '5s',
        })
        await workflow.do(`Wait again ${again}`, 'waitForTextTask', task, {
          retries: 2,
          retryDelay: '2s',
          compensate: false,
        })
        const now = await workflow.do(
          `Check again for a usage limit ${again}`,
          'checkUsageLimit',
          task,
          { retries: 2, retryDelay: '2s' },
        )
        limited = now.limited
        wait = now.wait
      }
    }
    return task
  },
})

// Every step only reads websites or saves a clinic under its own domain, so each may run again
// after a crash. One that keeps failing costs its own clinic and nothing else. A run that is cut off
// for good is taken up by `recoverClinicSearch`. Nothing here can send anything to a clinic.
export const findClinics = pikkuWorkflowFunc({
  description: 'Find clinics in a city and save what their websites say. Nobody is contacted.',
  auth: false,
  input: FindClinicsInput,
  output: FindClinicsResult,
  func: async (_services, data, { workflow }) => {
    const runId = workflow.runId
    const city = data.city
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
        'planClinicSearch',
        { runId, kinds: data.kinds },
        { retries: 2, retryDelay: '2s' },
      )
      let stop: 'browser' | 'assistant' | null = null
      for (const kind of plan.kinds) {
        if (!stop) {
          try {
            const task = await workflow.do(
              `Search for ${kind}`,
              'askForClinics',
              { about: 'list', runId, city, kind },
              { retries: 2, retryDelay: '5s', compensate: false },
            )
            const list = await workflow.do(
              `Read the results for ${kind}`,
              'takeClinicList',
              { kind, task },
              { retries: 2, retryDelay: '5s' },
            )
            stop = list.stop
          } catch {
            // The run's own history says which kind failed. The others go on.
          }
        }
      }
      const chosen = await workflow.do(
        'Choose the clinics to check',
        'chooseClinics',
        { runId, limit: data.limit },
        { retries: 2, retryDelay: '2s' },
      )
      let linkedin = true
      for (const clinic of chosen.clinics) {
        if (!stop) {
          try {
            const site = await workflow.do(
              `Read the website of ${clinic.domain}`,
              'askForClinics',
              { about: 'website', runId, city, clinic },
              { retries: 2, retryDelay: '5s', compensate: false },
            )
            const saved = await workflow.do(
              `Save ${clinic.domain}`,
              'saveCheckedClinic',
              { clinic, task: site },
              { retries: 2, retryDelay: '5s' },
            )
            stop = saved.stop
            if (saved.askLinkedIn && linkedin) {
              const profile = await workflow.do(
                `Look for ${clinic.domain} on LinkedIn`,
                'askForClinics',
                { about: 'linkedin', runId, city, clinic },
                { retries: 2, retryDelay: '5s', compensate: false },
              )
              const contact = await workflow.do(
                `Save the contact of ${clinic.domain}`,
                'saveClinicContact',
                { clinic, task: profile },
                { retries: 2, retryDelay: '5s' },
              )
              // A sign-in page, a check or a limit ends the reading of LinkedIn for this run.
              if (contact.stop) linkedin = false
            }
            if (saved.proposed && data.pitch) {
              const message = await workflow.do(
                `Draft a message to ${clinic.domain}`,
                'askForClinics',
                { about: 'draft', runId, clinic, pitch: data.pitch },
                { retries: 2, retryDelay: '5s', compensate: false },
              )
              await workflow.do(
                `Save the draft for ${clinic.domain}`,
                'saveClinicDraft',
                { clinic, task: message, pitch: data.pitch },
                { retries: 2, retryDelay: '5s' },
              )
            }
          } catch {
            // The same for a clinic.
          }
        }
      }
      await workflow.do(
        'Settle the search',
        'settleClinicSearch',
        { runId, stop },
        { retries: 2, retryDelay: '2s' },
      )
      return { outcome: stop ? ('needs_person' as const) : ('done' as const), stop }
    } catch (error) {
      await workflow.do(
        'Settle the failed search',
        'settleClinicSearch',
        { runId, stop: null },
        { retries: 2, retryDelay: '2s' },
      )
      throw new Error((error as Error).message)
    }
  },
})
