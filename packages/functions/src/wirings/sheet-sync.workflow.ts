import { z } from 'zod'
import { pikkuWorkflowFunc } from '#pikku/workflow'
import {
  CatalogSyncResult,
  ConnectorPlanInput,
  ConnectorPlanResult,
  SheetSyncInput,
} from '../functions/workflow/sheet-sync.schemas.js'

export const CONNECTOR_ROWS = 'The connector confirms the planned rows'
export const SYNC_STOPPED =
  'The sync stopped while writing to Google Sheets. Your changes are saved here. Sync again to finish.'
export const ConnectorRowsWritten = z.object({ written: z.literal(true) })

export const syncApplicationCatalogs = pikkuWorkflowFunc({
  description: 'Reconcile the local application catalogs with the Google Sheets tracker.',
  auth: false,
  input: SheetSyncInput,
  output: CatalogSyncResult,
  func: async (_services, _data, { workflow }) => {
    let more = true
    // An edit saved during a pass gets another one. Edits that keep coming wait for the next sync.
    const passes = [1, 2, 3]
    for (const _pass of passes) {
      if (more) {
        const compared = await workflow.do(
          'Compare both sides',
          'compareCatalogs',
          {},
          {
            retries: 2,
            retryDelay: '5s',
          },
        )
        if (!compared.connected) return { state: 'not-connected' as const }
        let rows: { tab: string; id: string; digest: string }[] = []
        if (compared.toWrite > 0) {
          try {
            // An added row may have moved, so this is never repeated. A new pass or sync compares again.
            const written = await workflow.do(
              'Write changed rows',
              'writeCatalogRows',
              {},
              {
                retries: 0,
              },
            )
            if (!written.connected) return { state: 'not-connected' as const }
            rows = written.rows
          } catch {
            // An error lands here. A crash does not: resumeCatalogSync starts a new sync for it.
            await workflow.do(
              'Read back an interrupted write',
              'compareCatalogs',
              {},
              {
                retries: 2,
                retryDelay: '5s',
              },
            )
            throw new Error(SYNC_STOPPED)
          }
        }
        const confirmed = await workflow.do(
          'Confirm written rows',
          'confirmCatalogRows',
          { rows, queuedRevision: compared.queuedRevision },
          { retries: 2, retryDelay: '5s' },
        )
        if (!confirmed.connected) return { state: 'not-connected' as const }
        more = confirmed.more
      }
    }
    return { state: 'synced' as const }
  },
})

export const connectorCatalogPlan = pikkuWorkflowFunc({
  description: 'Keep a connector sync plan until its rows are confirmed or 15 minutes pass.',
  auth: false,
  input: ConnectorPlanInput,
  output: ConnectorPlanResult,
  func: async (_services, _data, { workflow }) => {
    const answer = await workflow.approval(CONNECTOR_ROWS, {
      schema: ConnectorRowsWritten,
      approvers: 'any',
      expiry: '15min',
    })
    if (answer.status === 'expired') return { state: 'expired' as const }
    return { state: 'confirmed' as const }
  },
})
