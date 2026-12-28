import type { JSONValue } from '@pikku/core/utils'
import { ConflictError, ServiceUnavailableError } from '#pikku/error'
import { pikkuSessionlessFunc, pikkuVoidFunc } from '#pikku/function'
import type { GoogleSheetsGateway } from '../../job-applier/google-sheets.js'
import { connectorSnapshot } from '../../job-applier/sheet-sync-runtime.js'
import type { LocalSheetStore } from '../../job-applier/local-sheet-store.js'
import { refuseInPreview } from '../../lib/preview.js'
import { nextRun } from '../../lib/start-once.js'
import { CONNECTOR_ROWS, SYNC_STOPPED } from '../../wirings/sheet-sync.workflow.js'
import type { SingletonServices } from '../../application-types.js'
import {
  CatalogComparison,
  CatalogConfirmation,
  CatalogConfirmInput,
  CatalogSyncResult,
  CatalogWrite,
  ConnectorConfirm,
  ConnectorPlan,
  ConnectorPlanInput,
  ConnectorSnapshot,
  SheetSyncInput,
  SheetSyncStatus,
} from '../../schemas/workflow/sheet-sync.schemas.js'

const syncWorkflow = 'syncApplicationCatalogs'
const planWorkflow = 'connectorCatalogPlan'
const expired = 'The connector plan expired. Read the tracker and plan the sync again.'
const unfinished = (state: string | undefined) => state === 'running' || state === 'suspended'

type Runs = Pick<SingletonServices, 'workflowRunService'>['workflowRunService']

async function latestSync(runs: Runs) {
  return (await runs?.listRuns({ workflowName: syncWorkflow, limit: 1 }))?.[0]
}

/** Pikku's own record of the failure. After a crash its message names internals, so it is put plainly. */
async function failure(runs: Runs, run: Awaited<ReturnType<typeof latestSync>>) {
  if (run?.status !== 'failed') return undefined
  const steps = await runs?.getRunSteps(run.id)
  return steps?.some((step) => step.rpcName === 'writeCatalogRows' && step.status === 'failed')
    ? SYNC_STOPPED
    : run.error?.message
}

async function status(catalog: LocalSheetStore, runs: Runs, gateway?: GoogleSheetsGateway) {
  const [local, run] = await Promise.all([catalog.status(), latestSync(runs)])
  const refused = CatalogSyncResult.safeParse(run?.output).data?.state === 'not-connected'
  return {
    configured: Boolean(gateway) && !refused,
    dirty: local.pending,
    conflicts: local.conflicts,
    lastSyncedAt: local.lastSyncAt ?? undefined,
    error: await failure(runs, run),
    queued: local.queued,
    running: unfinished(run?.status),
  }
}

/** Missing or refused access is not a failure: the edits simply stay pending. */
async function whenConnected<T>(gateway: GoogleSheetsGateway | undefined, task: () => Promise<T>) {
  refuseInPreview()
  if (!gateway) return undefined
  try {
    return await task()
  } catch (error) {
    if (error instanceof ServiceUnavailableError) return undefined
    throw error
  }
}

export const getCatalogSyncStatus = pikkuSessionlessFunc({
  description: 'Read pending catalog work and unresolved sync conflicts.',
  input: SheetSyncInput,
  output: SheetSyncStatus,
  func: async ({ catalogSheets, googleSheets, workflowRunService }) =>
    status(catalogSheets, workflowRunService, googleSheets),
})

export const startManualCatalogSync = pikkuSessionlessFunc({
  description: 'Start or join a sync of the two local catalogs with the Google Sheets tracker.',
  input: SheetSyncInput,
  output: SheetSyncStatus,
  func: async (
    { catalogSheets, googleSheets, kysely, workflowService, workflowRunService },
    _input,
    { rpc },
  ) => {
    refuseInPreview()
    if (!workflowService) throw new ServiceUnavailableError('Workflow storage unavailable')
    await catalogSheets.requestSync()
    if (googleSheets) {
      const next = await nextRun(
        { kysely, workflowService },
        { workflow: 'syncApplicationCatalogs', key: 'sheet-sync', again: 'when-finished' },
      )
      if (next.start) {
        try {
          await rpc.startWorkflow('syncApplicationCatalogs', {}, next.start)
        } catch (error) {
          // Another request started this same run first.
          if (!(await workflowService.getRun(next.runId))) throw error
        }
      }
    }
    return status(catalogSheets, workflowRunService, googleSheets)
  },
})

export const resumeCatalogSync = pikkuVoidFunc({
  description: 'Start the requested sync again after the app closed during its write.',
  func: async ({ kysely, workflowService, workflowRunService }, _input, { rpc }) => {
    const run = await latestSync(workflowRunService)
    if (!workflowService || !workflowRunService || run?.status !== 'failed') return
    // Pikku never repeats the write itself. A new sync compares both sides first. Any other
    // failure waits for the person.
    const steps = await workflowRunService.getRunSteps(run.id)
    if (!steps.some((step) => step.error?.name === 'WorkflowStepLeaseExpiredError')) return
    const next = await nextRun(
      { kysely, workflowService },
      { workflow: 'syncApplicationCatalogs', key: 'sheet-sync', again: 'when-finished' },
    )
    if (!next.start) return
    try {
      await rpc.startWorkflow('syncApplicationCatalogs', {}, next.start)
    } catch (error) {
      if (!(await workflowService.getRun(next.runId))) throw error
    }
  },
})

export const compareCatalogs = pikkuSessionlessFunc({
  description: 'Read the tracker, save its changes and count the local rows it lacks.',
  input: SheetSyncInput,
  output: CatalogComparison,
  func: async ({ catalogSheets, googleSheets }) => {
    const compared = await whenConnected(googleSheets, () => catalogSheets.compare(googleSheets))
    return compared
      ? { connected: true, ...compared }
      : { connected: false, pulled: 0, toWrite: 0, conflicts: 0, queuedRevision: 0 }
  },
})

export const writeCatalogRows = pikkuSessionlessFunc({
  description: 'Reread the tracker and write only the local rows it still lacks.',
  input: SheetSyncInput,
  output: CatalogWrite,
  func: async ({ catalogSheets, googleSheets }) => {
    const rows = await whenConnected(googleSheets, () => catalogSheets.push(googleSheets))
    return { connected: Boolean(rows), rows: rows ?? [] }
  },
})

export const confirmCatalogRows = pikkuSessionlessFunc({
  description: 'Read the tracker back and record which written rows arrived.',
  input: CatalogConfirmInput,
  output: CatalogConfirmation,
  func: async ({ catalogSheets, googleSheets }, { rows, queuedRevision }) => {
    const more = await whenConnected(googleSheets, () =>
      catalogSheets.confirm(rows, queuedRevision, googleSheets),
    )
    return { connected: more !== undefined, more: more ?? false }
  },
})

export const planConnectorCatalogSync = pikkuSessionlessFunc({
  description: 'Compare live tracker rows provided by a connector with the local catalogs.',
  input: ConnectorSnapshot,
  output: ConnectorPlan,
  func: async ({ catalogSheets }, snapshot, { rpc }) => {
    const plan = await catalogSheets.plan(connectorSnapshot(snapshot))
    const { runId } = await rpc.startWorkflow('connectorCatalogPlan', {
      rows: plan.rows,
      queuedRevision: plan.queuedRevision,
    })
    return {
      token: runId,
      updates: plan.updates,
      preconditions: plan.preconditions as { range: string; values: JSONValue[][] }[],
      conflicts: plan.conflicts.length,
    }
  },
})

export const confirmConnectorCatalogSync = pikkuSessionlessFunc({
  description: 'Reconcile verified post-write connector rows and acknowledge completed changes.',
  input: ConnectorConfirm,
  output: SheetSyncStatus,
  func: async (
    { catalogSheets, googleSheets, workflowService, workflowRunService },
    { token, requirements, questions },
  ) => {
    refuseInPreview()
    if (!workflowService) throw new ServiceUnavailableError('Workflow storage unavailable')
    const run = await workflowService.getRun(token)
    if (run?.workflow !== planWorkflow || !unfinished(run.status)) throw new ConflictError(expired)
    if (unfinished((await latestSync(workflowRunService))?.status))
      throw new ConflictError('Application catalog sync is already running.')
    const plan = ConnectorPlanInput.parse(run.input)
    const readback = connectorSnapshot({ requirements, questions })
    if (!(await catalogSheets.holds(plan.rows, readback)))
      throw new ConflictError(
        'The tracker does not contain the planned revision. Reread it and retry.',
      )
    // Answering first refuses a late or repeated confirmation before anything is saved.
    await workflowService.approveStep(token, CONNECTOR_ROWS, { written: true })
    await catalogSheets.confirm(plan.rows, plan.queuedRevision, readback)
    return status(catalogSheets, workflowRunService, googleSheets)
  },
})
