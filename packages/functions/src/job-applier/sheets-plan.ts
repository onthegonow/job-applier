import { join } from 'node:path'
import { jobApplierPaths, readJson } from './storage.js'
import { listScoutJobs, readScoringProfile, type ScoutJob, type ScoringProfile } from './scout.js'

export const trackerHeaders = [
  'Position title',
  'Company',
  'Score',
  'Status',
  'Direct',
  'Fit / 5',
  'Industry or stage',
  'Location',
  'Workplace',
  'Listing',
  'Experience match',
  'Check before applying',
  'Compensation',
  'Entered',
  'Last seen',
  'Age at capture',
  'Local HTML file',
  'LinkedIn ID',
  'Applied',
  'Notes',
  'Last response',
  'Response',
  'Mutuals',
  'Location fit',
  'Start application',
] as const

import type { Cell, TrackerPlan } from './scout.schemas.js'

type CellData = Cell | number | string | boolean | null | undefined

function googleDate(date: string) {
  return (Date.parse(date + 'T00:00:00Z') - Date.UTC(1899, 11, 30)) / 86_400_000
}

function cell(value: CellData): Cell {
  if (value == null) return {}
  if (typeof value !== 'object') {
    return {
      userEnteredValue:
        typeof value === 'boolean'
          ? { boolValue: value }
          : typeof value === 'number'
            ? { numberValue: value }
            : { stringValue: value },
    }
  }
  return value
}

function writeRow(
  sheetId: number,
  row: number,
  column: number,
  values: CellData[],
  fields = 'userEnteredValue',
) {
  return {
    updateCells: {
      range: {
        sheetId,
        startRowIndex: row - 1,
        endRowIndex: row,
        startColumnIndex: column,
        endColumnIndex: column + values.length,
      },
      rows: [{ values: values.map(cell) }],
      fields,
    },
  }
}

function record(job: ScoutJob, row: number, profile: ScoringProfile): CellData[] {
  const review = job.review
  if (!review) throw new Error('Tracked listing is missing its review.')
  const formula = `=ROUND(F${row}*Progress!$B$9/5+MIN(N(E${row}),Progress!$B$13)*Progress!$B$10/Progress!$B$13+IF(REGEXMATCH(G${row},Progress!$B$14),Progress!$B$11,0)+X${row}*Progress!$B$12,1)`
  return [
    job.title,
    job.company,
    { userEnteredValue: { formulaValue: formula } },
    'New',
    review.direct,
    review.fit,
    review.tags.join(', '),
    review.location,
    review.mode,
    {
      userEnteredValue: { stringValue: 'LinkedIn' },
      userEnteredFormat: { textFormat: { link: { uri: job.url } } },
    },
    review.reason,
    review.check,
    review.pay,
    googleDate(job.first),
    googleDate(job.last),
    review.age,
    job.versions.at(-1)?.path,
    job.id,
    null,
    null,
    null,
    null,
    review.mutual,
    profile.markets[review.market],
    false,
  ]
}

export function buildTrackerPlan(
  jobs: ScoutJob[],
  current: string[],
  profile: ScoringProfile,
  sheetId: number,
  capacity = 500,
): TrackerPlan {
  if (current.length !== new Set(current).size || !current.every((id) => /^[0-9]+$/.test(id))) {
    throw new Error('Check for blank, duplicate or invalid IDs before syncing.')
  }
  if (current.length + 1 > capacity)
    throw new Error('Extend the tracker grid and formatting before syncing.')
  const order = new Map(current.map((id, index) => [id, index + 2]))
  const writes: TrackerPlan['writes'] = []
  for (const job of jobs) {
    if (job.score == null) continue
    const existing = order.get(job.id)
    const row = existing ?? order.size + 2
    if (row > capacity) throw new Error('Extend the tracker grid and formatting before syncing.')
    order.set(job.id, row)
    const values = record(job, row, profile)
    // Keep status, applied/notes/response, and manually sourced network evidence.
    writes.push(writeRow(sheetId, row, 0, values.slice(0, existing ? 3 : 4)))
    if (values[4] != null) writes.push(writeRow(sheetId, row, 4, values.slice(4, 5)))
    writes.push(writeRow(sheetId, row, 5, values.slice(5, 9)))
    writes.push(
      writeRow(
        sheetId,
        row,
        9,
        values.slice(9, 10),
        'userEnteredValue,userEnteredFormat.textFormat.link',
      ),
    )
    writes.push(writeRow(sheetId, row, 10, values.slice(10, 18)))
    if (values[22] != null) writes.push(writeRow(sheetId, row, 22, values.slice(22, 23)))
    writes.push(writeRow(sheetId, row, 23, values.slice(23, 24)))
    if (!existing) writes.push(writeRow(sheetId, row, 24, values.slice(24, 25)))
  }
  const sort: TrackerPlan['sort'] = order.size
    ? [
        {
          sortRange: {
            range: {
              sheetId,
              startRowIndex: 1,
              endRowIndex: order.size + 1,
              startColumnIndex: 0,
              endColumnIndex: trackerHeaders.length,
            },
            sortSpecs: [
              { dimensionIndex: 2, sortOrder: 'DESCENDING' },
              { dimensionIndex: 4, sortOrder: 'DESCENDING' },
              { dimensionIndex: 1, sortOrder: 'ASCENDING' },
            ],
          },
        },
      ]
    : []
  return { writes, sort }
}

export function planTrackerSync(
  currentIds: string[],
  initial = false,
  capacity = 500,
  paths = jobApplierPaths(),
) {
  if (!currentIds.length && !initial)
    throw new Error('Verify the live ID range before attempting an initial sync.')
  const config = readJson<{ sheetId: number }>(join(paths.local, 'sheet.json'))
  return buildTrackerPlan(
    listScoutJobs(paths),
    currentIds,
    readScoringProfile(paths),
    config.sheetId,
    capacity,
  )
}
