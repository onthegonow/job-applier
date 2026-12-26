import { release } from 'node:os'
import type { SingletonServices } from '#pikku/function'
import settings from '../../../../release/settings.json' with { type: 'json' }
import { textProviders } from '../providers/adapters/index.js'
import { installedVersion } from './updates.js'

// A report is built from this list and from names and codes written in our own source. Error
// messages, step inputs, step outputs and paths are never read, so no private text can get in.
export const goals = {
  'find-jobs': 'Finding or saving jobs',
  assess: 'Assessing a job',
  resume: 'Working on a résumé',
  letter: 'Working on a cover letter',
  form: 'Filling an application form',
  outreach: 'Preparing outreach',
  mail: 'Checking application email',
  interviews: 'Preparing for an interview',
  sheet: 'Syncing the sheet',
  update: 'Updating Job Applier',
  other: 'Something else',
} as const

const sourceName = /^[A-Za-z][A-Za-z0-9:]{0,79}$/
const errorCode = /^(?:[A-Z][A-Z0-9_]{2,40}|[a-z]+(?:_[a-z]+){0,3})$/
const errorName = /^[A-Z][A-Za-z]{2,50}(?:Error|Exception)$/
const known = (value: unknown, pattern: RegExp) =>
  typeof value === 'string' && pattern.test(value) ? value : undefined

type Services = Pick<SingletonServices, 'kysely' | 'workflowRunService'>

export async function bugReport(
  { kysely, workflowRunService }: Services,
  { goal, runId, provider }: { goal: keyof typeof goals; runId?: string; provider?: string },
) {
  const run = runId ? await workflowRunService?.getRun(runId) : null
  const steps = run ? await workflowRunService?.getRunSteps(run.id) : undefined
  const failed = steps?.filter((step) => step.status === 'failed').at(-1)
  const error = failed?.error ?? run?.error
  const workflow = known(run?.workflow, sourceName) ?? 'none'
  const step = known(failed?.rpcName, sourceName) ?? 'none'
  const code = known(error?.code, errorCode) ?? known(error?.name, errorName) ?? 'none'
  const reportKey = [installedVersion, workflow, step, code].join('/')
  const sent = await kysely
    .selectFrom('jobApplierBugReports')
    .select('sentMs')
    .where('reportKey', '=', reportKey)
    .executeTakeFirst()
  const assistant = textProviders(kysely).find((each) => each.id === provider)?.id ?? 'none'
  return {
    to: settings.supportEmail,
    subject: `Job Applier ${installedVersion}: ${code} in ${step}`,
    body: [
      `Version: ${installedVersion}`,
      `System: ${process.platform} ${release()}`,
      `Assistant: ${assistant}`,
      `Doing: ${goals[goal]}`,
      `Workflow: ${workflow}`,
      `Step: ${step}`,
      `Error code: ${code}`,
    ].join('\n'),
    reportKey,
    alreadySent: Boolean(sent),
  }
}

export async function markSent({ kysely }: Pick<Services, 'kysely'>, reportKey: string) {
  await kysely
    .insertInto('jobApplierBugReports')
    .values({ reportKey, sentMs: Date.now() })
    .onConflict((conflict) => conflict.column('reportKey').doNothing())
    .execute()
}
