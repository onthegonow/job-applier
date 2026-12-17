import { z } from 'zod'
import { pikkuSessionlessFunc } from '#pikku/function'
import { planSheetsFromConnector } from '../../job-applier/sheet-plan.js'

export const ConnectorPlanInput = z.object({})
export const ConnectorPlanOutput = z.object({
  result: z.unknown(),
  updates: z.array(z.object({ range: z.string(), values: z.array(z.array(z.unknown())) })),
  preconditions: z.array(z.object({ range: z.string(), values: z.array(z.array(z.unknown())) })),
  readRanges: z.array(z.string()),
})

export const planSheetFromStdin = pikkuSessionlessFunc({
  description: 'Plan tracker operations from live connector ranges provided on standard input.',
  input: ConnectorPlanInput,
  output: ConnectorPlanOutput,
  func: async () => {
    process.stdin.setEncoding('utf8')
    let input = ''
    for await (const part of process.stdin) {
      input += part
      if (input.length > 10_000_000) throw new Error('The connector snapshot exceeds 10 MB.')
    }
    return planSheetsFromConnector(JSON.parse(input))
  },
})
