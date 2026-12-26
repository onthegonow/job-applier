import type { GoogleSheetsGateway } from './google-sheets.js'

export type SyncSnapshot = { requirements: unknown[][]; questions: unknown[][] }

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
