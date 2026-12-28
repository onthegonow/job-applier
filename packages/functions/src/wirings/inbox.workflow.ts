import { pikkuWorkflowFunc } from '#pikku/workflow'
import { MailCheckInput, MailCheckResult } from '../mail/mail.schemas.js'

// The shape in `text-task.workflow.ts`, once for each part of the mail since the last check. Each
// part moves the checkpoint with what it saved, so a check that stops continues from there. Steps
// carry IDs, times and counts. A run from an earlier version finds other inputs here and ends as
// failed. Its mail was not saved, so the next check reads it.
export const reviewApplicationInbox = pikkuWorkflowFunc({
  auth: false,
  description: 'Read every new email since the last check and file it under its application.',
  input: MailCheckInput,
  output: MailCheckResult,
  func: async (_, data, { workflow }) => {
    let added = 0
    try {
      const check = await workflow.do('Open the mail check', 'scanApplicationMail', data, {
        retries: 2,
        retryDelay: '2s',
      })
      const mail = { mailbox: check.mailbox, until: check.until }
      for (const turn of check.turns) {
        let asked = await workflow.do(
          `Give new mail to the assistant ${turn}`,
          'attributeMail',
          mail,
          {
            retries: 2,
            retryDelay: '5s',
          },
        )
        if (asked.asked) {
          await workflow.do(
            `Wait for the decisions ${turn}`,
            'waitForTextTask',
            { taskId: asked.taskId, provider: asked.provider },
            {
              retries: 2,
              retryDelay: '2s',
              compensate: false,
            },
          )
          // A usage limit is waited out, then the same mail is given again under a new key.
          const limit = await workflow.do(
            `Check for a usage limit ${turn}`,
            'checkUsageLimit',
            { taskId: asked.taskId, provider: asked.provider },
            { retries: 2, retryDelay: '2s' },
          )
          let limited = limit.limited
          let wait = limit.wait
          for (const again of limit.rounds) {
            if (limited) {
              await workflow.sleep(`Wait out the usage limit ${turn} ${again}`, wait)
              asked = await workflow.do(
                `Give new mail to the assistant again ${turn} ${again}`,
                'attributeMail',
                mail,
                { retries: 2, retryDelay: '5s' },
              )
              limited = false
              if (asked.asked) {
                await workflow.do(
                  `Wait for the decisions again ${turn} ${again}`,
                  'waitForTextTask',
                  { taskId: asked.taskId, provider: asked.provider },
                  {
                    retries: 2,
                    retryDelay: '2s',
                    compensate: false,
                  },
                )
                const next = await workflow.do(
                  `Check for a usage limit again ${turn} ${again}`,
                  'checkUsageLimit',
                  { taskId: asked.taskId, provider: asked.provider },
                  { retries: 2, retryDelay: '2s' },
                )
                limited = next.limited
                wait = next.wait
              }
            }
          }
          // Throws the task's own reason, or a timeout when it is still open.
          const saved = await workflow.do(
            `Save mail and checkpoint ${turn}`,
            'saveInboxEvents',
            { mailbox: check.mailbox, task: asked },
            { retries: 2, retryDelay: '5s' },
          )
          added += saved.added
          if (asked.asked) {
            await workflow.do(
              `Clear the task text ${turn}`,
              'clearTextTask',
              { taskId: asked.taskId, provider: asked.provider },
              { retries: 2, retryDelay: '5s' },
            )
          }
        }
      }
    } catch (error) {
      await workflow.do(
        'Record the failed check',
        'recordFailedMailCheck',
        { runId: workflow.runId, message: (error as Error).message },
        { retries: 2, retryDelay: '2s' },
      )
      throw new Error('Email check did not finish')
    }
    return { added }
  },
})
