import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs'
import { constants } from 'node:os'
import { join } from 'node:path'
import * as pikkuErrors from '#pikku/error'
import type { SingletonServices } from '#pikku/function'
import settings from '../../../../release/settings.json' with { type: 'json' }
import { readSetup } from '../providers/setup.js'
import { installedVersion } from './updates.js'

// The details are built from this list and from names and codes written in source code. Error
// messages, step inputs, step outputs and paths are never copied, so no private text can get in.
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

type Services = Pick<SingletonServices, 'kysely' | 'workflowService' | 'workflowRunService'>
type Runs = NonNullable<Services['workflowRunService']>
type Run = NonNullable<Awaited<ReturnType<Runs['getRun']>>>

async function faultOf(runs: Services['workflowRunService'], run: Run | null | undefined) {
  const steps = run ? await runs?.getRunSteps(run.id) : undefined
  const failed = steps?.filter((step) => step.status === 'failed').at(-1)
  const error = failed?.error ?? run?.error
  return {
    workflow: known(run?.workflow, sourceName) ?? 'none',
    step: known(failed?.rpcName, sourceName) ?? 'none',
    code: known(error?.code, errorCode) ?? known(error?.name, errorName) ?? 'none',
  }
}

/** Every word that may be copied from the log: error names and system codes that exist in code. */
const logWords = new Set([
  ...[...Object.getOwnPropertyNames(globalThis), ...Object.keys(pikkuErrors)].filter((name) =>
    errorName.test(name),
  ),
  ...Object.keys(constants.errno),
])
const sqliteCode = /^SQLITE_(?:BUSY|CONSTRAINT|CORRUPT|FULL|IOERR|LOCKED|NOTADB|READONLY)$/
/** A line of a stack inside the app's own compiled server, such as `at open (/$bunfs/root/x:5:10)`. */
const ownFrame =
  /^\s+at (?:async )?(?:([\w$.<>]{1,60}) )?\(?\/\$bunfs\/root\/[\w.-]+:(\d+):(\d+)\)?$/
const logBytes = 200_000
const logLines = 30

/** What the log says went wrong, with every other word of it left out. */
export function logTail(log: string) {
  const found: string[] = []
  for (const line of log.split('\n')) {
    const frame = ownFrame.exec(line)
    if (frame) {
      found.push(`  at ${frame[1] ?? 'unnamed'}:${frame[2]}:${frame[3]}`)
      continue
    }
    const level = /^(?:\[[\w-]+\] )?(ERROR|WARN|STACK):/.exec(line)?.[1]
    if (!level) continue
    const words = (line.match(/\w+/g) ?? []).filter(
      (word) => logWords.has(word) || sqliteCode.test(word),
    )
    found.push([level, ...new Set(words)].join(' '))
  }
  return found.slice(-logLines)
}

/** The Mac app keeps its server's output beside the data. A server started by hand has none. */
function readLog() {
  const folder = process.env.PIKKU_DATA_DIR
  if (!folder) return []
  try {
    const file = openSync(join(folder, 'server.log'), 'r')
    try {
      const { size } = fstatSync(file)
      const tail = Buffer.alloc(Math.min(size, logBytes))
      readSync(file, tail, 0, tail.length, size - tail.length)
      return logTail(tail.toString('utf8'))
    } finally {
      closeSync(file)
    }
  } catch {
    return []
  }
}

function macVersion() {
  try {
    const plist = readFileSync('/System/Library/CoreServices/SystemVersion.plist', 'utf8')
    return /<key>ProductVersion<\/key>\s*<string>([\d.]+)<\/string>/.exec(plist)?.[1] ?? 'unknown'
  } catch {
    return 'unknown'
  }
}

/** The chosen assistant and how it stands, in the app's own words for it. */
async function assistantLine(services: Services) {
  const setup = await readSetup(services).catch(() => undefined)
  const chosen = setup?.assistants.find(({ id }) => id === (setup.active ?? setup.about))
  if (!chosen) return 'none'
  return [chosen.id, chosen.state, chosen.problem].filter(Boolean).join(', ')
}

/** The details the person may add to a report. They read this exact text before it is sent. */
export async function bugReport(
  services: Services,
  { goal, runId }: { goal?: keyof typeof goals; runId?: string },
) {
  const { kysely, workflowRunService: runs } = services
  const fault = await faultOf(runs, runId ? await runs?.getRun(runId) : null)
  const reportKey = [installedVersion, fault.workflow, fault.step, fault.code].join('/')
  const reported = await kysely
    .selectFrom('jobApplierBugReports')
    .select('reportId')
    .where('reportKey', '=', reportKey)
    .executeTakeFirst()
  const failures: string[] = []
  for (const run of (await runs?.listRuns({ status: 'failed', limit: 5 })) ?? []) {
    const { workflow, step, code } = await faultOf(runs, run)
    failures.push(`  ${new Date(run.updatedAt).toISOString()} ${workflow} / ${step} / ${code}`)
  }
  const log = readLog()
  return {
    details: [
      `Job Applier: ${installedVersion}`,
      `macOS: ${macVersion()}`,
      `Assistant: ${await assistantLine(services)}`,
      ...(goal ? [`Doing: ${goals[goal]}`] : []),
      ...(runId
        ? [`Workflow: ${fault.workflow}`, `Step: ${fault.step}`, `Error code: ${fault.code}`]
        : []),
      ...(failures.length ? ['Recent failures:', ...failures] : []),
      ...(log.length ? ['Error log:', ...log] : []),
    ].join('\n'),
    reportKey,
    alreadySent: Boolean(reported),
  }
}

/** Keeps the report before anything is sent, so it cannot be lost. A repeated ID changes nothing. */
export async function keepReport(
  { kysely }: Pick<Services, 'kysely'>,
  report: { reportId: string; reportKey?: string; body: string },
) {
  await kysely
    .insertInto('jobApplierBugReports')
    .values({ ...report, reportKey: report.reportKey ?? null, createdMs: Date.now(), sentMs: null })
    .onConflict((conflict) => conflict.column('reportId').doNothing())
    .execute()
}

/**
 * Hands one kept report to the update server. Safe to repeat: the server keeps one report for each
 * ID, so an answer that got lost costs nothing.
 */
export async function deliverReport(
  { kysely, logger }: Pick<SingletonServices, 'kysely' | 'logger'>,
  reportId: string,
) {
  const report = await kysely
    .selectFrom('jobApplierBugReports')
    .select('body')
    .where('reportId', '=', reportId)
    .where('sentMs', 'is', null)
    .executeTakeFirst()
  if (!report?.body) return true
  try {
    const answer = await fetch(new URL('/v1/bug-reports', settings.updateOrigin), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: reportId, body: report.body }),
      signal: AbortSignal.timeout(15_000),
    })
    const received = answer.ok && ((await answer.json()) as { received?: unknown }).received
    if (received !== true) throw new Error(`The update server answered ${answer.status}.`)
  } catch (error) {
    logger.warn('A bug report has not arrived yet. It is kept and sent again.', error as Error)
    return false
  }
  await kysely
    .updateTable('jobApplierBugReports')
    .set({ sentMs: Date.now(), body: null })
    .where('reportId', '=', reportId)
    .execute()
  return true
}
