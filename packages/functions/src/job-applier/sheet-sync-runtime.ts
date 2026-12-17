import { digest } from './storage.js'
import type { GoogleSheetsGateway, SheetUpdate } from './google-sheets.js'

export type SyncSnapshot = { requirements: unknown[][]; questions: unknown[][] }

export type PendingSheetPlan = {
  updates: SheetUpdate[]
  queuedRevision: number
}

export function sheetSyncTickets() {
  const tickets = new Map<string, { plan: PendingSheetPlan; until: number }>()
  function clean() {
    const now = Date.now()
    for (const [token, entry] of tickets) if (entry.until <= now) tickets.delete(token)
  }
  return {
    add(plan: PendingSheetPlan) {
      clean()
      if (tickets.size >= 32)
        throw new Error('Review or finish the pending connector sync before opening a new plan.')
      const token = digest(JSON.stringify(plan))
      tickets.set(token, { plan, until: Date.now() + 15 * 60_000 })
      return token
    },
    peek(token: string) {
      clean()
      return tickets.get(token)?.plan
    },
    remove(token: string) {
      tickets.delete(token)
    },
  }
}

export type SheetSyncTickets = ReturnType<typeof sheetSyncTickets>

export function connectorSnapshot(snapshot: SyncSnapshot): GoogleSheetsGateway {
  return {
    async read(range) {
      switch (range) {
        case "'Job Requirements'!A1:G":
          return structuredClone(snapshot.requirements)
        case "'Application Submission Questions'!A1:O":
          return structuredClone(snapshot.questions)
        default:
          throw new Error('Unsupported connector catalog range.')
      }
    },
    async write() {
      throw new Error('Connector snapshots are read-only.')
    },
  }
}
