import { z } from 'zod'
import type { GoogleSheetsGateway, SheetUpdate } from './google-sheets.js'
import { listSelectedTrackerJobs } from './google-sheets.js'
import { analyzeJobRequirements, getReviewedRequirements } from './requirements.js'
import { AnalyzeJobInput } from './requirement.schemas.js'
import {
  captureSubmissionForm,
  getSubmissionForm,
  listAnswerHistory,
  listApprovedFormEvidence,
  listSubmissionForms,
  reviseSubmissionAnswer,
} from './forms.js'
import {
  AnswerInput,
  CaptureInput,
  FormListInput,
  FormRef,
  HistoryInput,
} from '../functions/forms/forms.schemas.js'
import { jobApplierPaths } from './storage.js'

const cell = z.union([z.string(), z.number(), z.boolean(), z.null()])
const grid = z.array(z.array(cell))
const toolInput = z.object({
  action: z.enum([
    'requirements-analyze',
    'requirements-read',
    'selected',
    'capture-form',
    'list-forms',
    'get-form',
    'edit-answer',
    'answer-history',
    'answer-evidence',
  ]),
  sheets: z.object({
    opportunities: grid.optional(),
    requirements: grid.optional(),
    questions: grid.optional(),
  }),
  input: z.unknown().optional(),
  extraction: z.unknown().optional(),
})

function columnNumber(column: string) {
  let index = 0
  for (const c of column) index = index * 26 + c.charCodeAt(0) - 64
  return index - 1
}

function rangeParts(range: string) {
  const match = range.match(/^'?([^'!]+)'?!([A-Z]+)(\d+)(?::([A-Z]+)(\d+)?)?$/)
  if (!match) throw new Error('Unsupported connector range.')
  const [, name, firstColumn, firstRow, lastColumn, lastRow] = match
  const tab: keyof z.infer<typeof toolInput>['sheets'] | undefined =
    name === 'Opportunities'
      ? 'opportunities'
      : name === 'Job Requirements'
        ? 'requirements'
        : name === 'Application Submission Questions'
          ? 'questions'
          : undefined
  if (!tab) throw new Error('Unsupported connector tab.')
  return {
    tab,
    c1: columnNumber(firstColumn!),
    c2: columnNumber(lastColumn ?? firstColumn!),
    r1: Number(firstRow) - 1,
    r2: lastRow ? Number(lastRow) - 1 : lastColumn ? Infinity : Number(firstRow) - 1,
  }
}

export function previewSheets(values: z.infer<typeof toolInput>['sheets']) {
  const baseline = structuredClone(values)
  const data = structuredClone(values)
  const updates: SheetUpdate[] = []
  const preconditions: { range: string; values: unknown[][] }[] = []
  const readRanges = new Set<string>()

  function rowRange(from: typeof data, range: string): unknown[][] {
    const { tab, c1, c2, r1, r2 } = rangeParts(range)
    const gridRows = from[tab]
    if (!gridRows)
      throw new Error('Read the full corresponding tab from the Google Sheets connector first.')
    // Google omits trailing rows and columns. Keep explicit values and position.
    return gridRows.slice(r1, r2 + 1).map((row) => row.slice(c1, c2 + 1))
  }

  const gateway: GoogleSheetsGateway = {
    read: async (range) => {
      readRanges.add(range)
      return rowRange(data, range)
    },
    write: async (writes) => {
      for (const write of writes) {
        const { tab, c1, c2, r1, r2 } = rangeParts(write.range)
        const rows = data[tab]
        if (
          !rows ||
          !Number.isFinite(r2) ||
          write.values.length !== r2 - r1 + 1 ||
          write.values.some((row) => row.length !== c2 - c1 + 1)
        ) {
          throw new Error('The getter and update must cover the same explicit Sheet cells.')
        }
        preconditions.push({ range: write.range, values: rowRange(baseline, write.range) })
        updates.push(write)
        for (const [i, row] of write.values.entries()) {
          while (rows.length <= r1 + i) rows.push([])
          const target = rows[r1 + i]!
          for (const [j, value] of row.entries()) target[c1 + j] = value
        }
      }
    },
  }
  return { gateway, updates, preconditions, readRanges }
}

export async function planSheetsFromConnector(request: unknown, paths = jobApplierPaths()) {
  const { action, sheets, input, extraction } = toolInput.parse(request)
  const { gateway, updates, preconditions, readRanges } = previewSheets(sheets)
  let result: unknown
  switch (action) {
    case 'requirements-analyze': {
      const { jobId } = AnalyzeJobInput.parse(input)
      const model =
        extraction === undefined
          ? undefined
          : {
              model: 'codex-connector',
              extract: async () => extraction,
            }
      result = await analyzeJobRequirements(gateway, jobId, model, paths)
      break
    }
    case 'requirements-read': {
      const { jobId } = AnalyzeJobInput.parse(input)
      result = await getReviewedRequirements(gateway, jobId, paths)
      break
    }
    case 'selected':
      result = { jobs: await listSelectedTrackerJobs(gateway) }
      break
    case 'capture-form':
      result = await captureSubmissionForm(gateway, CaptureInput.parse(input), paths)
      break
    case 'list-forms':
      result = { forms: await listSubmissionForms(gateway, FormListInput.parse(input).jobId) }
      break
    case 'get-form': {
      const { jobId, formId } = FormRef.parse(input)
      result = await getSubmissionForm(gateway, jobId, formId, paths)
      break
    }
    case 'edit-answer':
      result = await reviseSubmissionAnswer(gateway, AnswerInput.parse(input), paths)
      break
    case 'answer-history': {
      const { jobId, formId, questionId } = HistoryInput.parse(input)
      result = { answers: await listAnswerHistory(gateway, jobId, formId, questionId) }
      break
    }
    case 'answer-evidence':
      result = { evidence: await listApprovedFormEvidence(gateway) }
      break
  }
  return { result, updates, preconditions, readRanges: [...readRanges] }
}
