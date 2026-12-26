import { ServiceUnavailableError } from '#pikku/error'
import { join } from 'node:path'
import { refuseInPreview } from '../lib/preview.js'
import { jobApplierPaths, readJson } from './storage.js'

type SheetValue = string | number | boolean
export type SheetUpdate = { range: string; values: SheetValue[][] }
export type GoogleSheetsGateway = {
  read(range: string): Promise<unknown[][]>
  write(updates: SheetUpdate[]): Promise<void>
}

export function googleSheetsGateway(
  token: string,
  spreadsheet?: string,
  transport: typeof fetch = fetch,
): GoogleSheetsGateway {
  async function request(resource: string, init?: RequestInit): Promise<unknown> {
    refuseInPreview()
    const id =
      spreadsheet ??
      readJson<{ spreadsheet: string }>(join(jobApplierPaths().local, 'sheet.json')).spreadsheet
    if (!/^[\w-]{10,}$/.test(id))
      throw new Error('Set the tracker spreadsheet ID in local/sheet.json.')
    const response = await transport(
      'https://sheets.googleapis.com/v4/spreadsheets/' + id + resource,
      {
        ...init,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
      },
    )
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        throw new ServiceUnavailableError(
          'Google Sheets access expired or lacks permission. Refresh JOB_APPLIER_GOOGLE_ACCESS_TOKEN and restart Job Applier.',
        )
      }
      throw new Error(`The Google Sheets API returned HTTP ${response.status}.`)
    }
    return response.json()
  }
  return {
    async read(range) {
      const result = (await request(
        '/values/' + encodeURIComponent(range) + '?valueRenderOption=UNFORMATTED_VALUE',
      )) as { values?: unknown[][] }
      return result.values ?? []
    },
    async write(updates) {
      if (updates.length)
        await request('/values:batchUpdate', {
          method: 'POST',
          body: JSON.stringify({ valueInputOption: 'RAW', data: updates }),
        })
    },
  }
}

export function requireGoogleSheets(service?: GoogleSheetsGateway): GoogleSheetsGateway {
  refuseInPreview()
  if (!service)
    throw new ServiceUnavailableError(
      'Connect Google Sheets with JOB_APPLIER_GOOGLE_ACCESS_TOKEN or use the Codex Google Sheets connector.',
    )
  return service
}

export async function assertSelectedInTracker(
  sheets: GoogleSheetsGateway,
  jobId: string,
): Promise<void> {
  const values = await sheets.read("'Opportunities'!R1:Y")
  if (values[0]?.[0] !== 'LinkedIn ID' || values[0]?.[7] !== 'Start application') {
    throw new Error(
      'Verify the Opportunities LinkedIn ID and Start application columns before continuing.',
    )
  }
  const matches = values.slice(1).filter((row) => String(row[0]) === jobId)
  if (matches.length !== 1 || matches[0]?.[7] !== true) {
    throw new Error(
      'Check Start application for this exact LinkedIn job in the Google Sheets tracker.',
    )
  }
}

export async function listSelectedTrackerJobs(sheets: GoogleSheetsGateway) {
  const values = await sheets.read("'Opportunities'!A1:Y")
  const header = values[0]
  if (header?.[17] !== 'LinkedIn ID' || header[24] !== 'Start application') {
    throw new Error(
      'Verify the Opportunities LinkedIn ID and Start application columns before continuing.',
    )
  }
  const occurrences = new Map<string, number>()
  for (const row of values.slice(1)) {
    const id = typeof row[17] === 'string' || typeof row[17] === 'number' ? String(row[17]) : ''
    if (id) occurrences.set(id, (occurrences.get(id) ?? 0) + 1)
  }
  return values.slice(1).flatMap((row) => {
    const [title, company] = row
    if (row[24] !== true || (typeof row[17] !== 'string' && typeof row[17] !== 'number')) return []
    const id = String(row[17])
    if (
      !/^\d{1,24}$/.test(id) ||
      occurrences.get(id) !== 1 ||
      typeof title !== 'string' ||
      typeof company !== 'string'
    ) {
      throw new Error(
        'Verify each checked tracker row has one valid LinkedIn job ID, title and company.',
      )
    }
    return [{ id, title, company }]
  })
}
