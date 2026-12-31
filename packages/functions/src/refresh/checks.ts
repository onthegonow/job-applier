import type { z } from 'zod'
import type { SingletonServices } from '#pikku/function'
import type { Check as CheckSchema } from '../job-applier/action-items.schemas.js'
import { browserRun, type jobs } from '../job-applier/outreach.js'
import { replyChecks } from '../job-applier/outreach-run.js'
import { stepTitle } from '../lib/step-name.js'
import { checkDue, mailDueAt } from '../mail/windows.js'
import type { SetupView } from '../schemas/providers/provider.schemas.js'
import { browserChoice, waitsForPerson } from '../services/background-browser.js'
import { settings } from './settings.js'

type Check = z.infer<typeof CheckSchema>
type Reason = Check['reason']
type Setup = Pick<z.infer<typeof SetupView>, 'next' | 'about' | 'assistants'>
type Services = Pick<SingletonServices, 'kysely' | 'workflowRunService'>
type Known = {
  jobs: Awaited<ReturnType<typeof jobs>>
  setup: Setup | null
  paused: boolean
  /** Whether a mail check has a run. */
  mailRuns: boolean
}

// Why the last check failed, when the person has to act. Anything else is just tried again.
const assistantFailures = ['signed_out', 'needs_user', 'quota', 'unavailable']
const reasons: Record<string, Reason> = {
  ...Object.fromEntries(assistantFailures.map((code) => [code, 'assistant'])),
  mailbox: 'mail',
  connector: 'mail',
  format: 'mailForm',
  signIn: 'signIn',
  no_browser: 'signIn',
  browser: 'browser',
  review: 'linkedin',
  account: 'linkedin',
}

/** The run that looks for replies on LinkedIn, and what it waits for. */
async function linkedinRun({ kysely, workflowRunService: runs }: Services) {
  for (const status of ['running', 'suspended'] as const) {
    const found = await runs?.listRuns({
      workflowName: 'linkedinOutreach',
      status,
      limit: 20,
    })
    const run = found?.find(({ input }) => input?.mode === 'recover')
    if (!run) continue
    let reason: Reason = null
    if (await waitsForPerson(kysely, run.id)) {
      const { personProblem } = await browserChoice(kysely)
      reason = personProblem === 'signed_out' ? 'signIn' : 'browser'
    } else if ((await browserRun(kysely)) !== run.id) {
      const last = (await runs!.getRunSteps(run.id)).at(-1)
      if (last && stepTitle(last.stepName) === 'Wait for the browser') reason = 'browser'
    }
    return { reason }
  }
  return null
}

/**
 * Both checks for replies as the header shows them. When each is due comes from the rules that
 * start it, so the page never works it out.
 */
export async function readChecks(
  services: Services,
  { jobs: list, setup, paused, mailRuns }: Known,
  now: number,
): Promise<Check[]> {
  const { mailbox, enabled, scanIntervalHours, linkedinEnabled } = settings()
  const about = setup?.assistants.find(({ id }) => id === setup.about)
  const stuck = setup?.next === 'install' || setup?.next === 'choose' || about?.state === 'problem'
  const outside: Reason = paused ? 'paused' : stuck ? 'assistant' : null
  const check = (
    kind: Check['kind'],
    at: number,
    run: { reason: Reason } | null,
    failure: string | null,
  ): Check => {
    if (run) {
      const reason = outside ?? run.reason
      return { kind, state: reason ? 'waiting' : 'running', reason, at: null }
    }
    if (at <= now)
      return {
        kind,
        state: outside ? 'waiting' : 'due',
        reason: outside,
        at: null,
      }
    // It failed for something the person can end, so it is late although it has a next try.
    const reason = (failure && reasons[failure]) || null
    return { kind, state: reason ? 'waiting' : 'scheduled', reason, at }
  }
  const without = (kind: Check['kind'], state: 'off' | 'idle'): Check => ({
    ...{ kind, state },
    ...{ reason: null, at: null },
  })

  const row = mailbox
    ? await services.kysely
        .selectFrom('jobApplierInbox')
        .selectAll()
        .where('mailbox', '=', mailbox)
        .executeTakeFirst()
    : undefined
  const hours = scanIntervalHours
  const mail = !enabled
    ? without('mail', 'off')
    : !mailbox
      ? without('mail', 'idle')
      : check(
          'mail',
          // One that ran out of turns goes on at the next look of the schedule.
          checkDue(row, { enabled, hours }, now) ? now : mailDueAt(row, hours),
          mailRuns ? { reason: null } : null,
          row?.lastError ?? null,
        )
  if (!linkedinEnabled) return [mail, without('linkedin', 'off')]
  const { at, failure } = await replyChecks(services.kysely, async () => list, now)
  if (at === null) return [mail, without('linkedin', 'idle')]
  return [mail, check('linkedin', at, await linkedinRun(services), failure?.reason ?? null)]
}
