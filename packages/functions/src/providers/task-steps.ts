import type { ContentService } from '@pikku/core/services'
import type { Kysely } from 'kysely'
import { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import type { GoogleSheetsGateway } from '../job-applier/google-sheets.js'
import { formSteps } from '../job-applier/form-steps.js'
import type { BackgroundBrowser } from '../services/background-browser.js'
import { browserSteps } from '../job-applier/browser-steps.js'
import { outreachSteps } from '../job-applier/outreach-steps.js'

export type StepServices = {
  kysely: Kysely<DB>
  catalogSheets: GoogleSheetsGateway
  /** Without it, browser work goes to the person's own browser. */
  backgroundBrowser?: BackgroundBrowser
  /** Without it, a search for people keeps no photos. */
  content?: ContentService
  /** Where a search says how it judged the photos on a page. */
  logger?: { info: (message: string) => void; warn: (message: string) => void }
}

export type StepCall = { name: string; input: unknown }

/**
 * Answers a worker's calls while it works on a browser task: leave to type or send, the next
 * form field. It decides from saved records and the stored context only, never from memory, so a
 * call after a restart gets the right answer. A refusal is an answer, such as `{ stop: true }`.
 */
export type StepHandler = {
  tools: readonly {
    name: string
    description: string
    inputSchema: Record<string, unknown>
  }[]
  answer(services: StepServices, context: unknown, call: StepCall): Promise<unknown>
}

// Read on use: a handler's own imports can lead back here before it is ready.
const handlers = () =>
  ({
    outreach: outreachSteps,
    form: formSteps,
    browser: browserSteps,
  }) satisfies Record<string, StepHandler>
export type StepHandlerName = keyof ReturnType<typeof handlers>
export const StepHandlerName = z.enum([
  'outreach',
  'form',
  'browser',
]) satisfies z.ZodType<StepHandlerName>

export const stepTools = (handler: StepHandlerName) => handlers()[handler].tools

export type BoundSteps = {
  handler: StepHandlerName
  /** JSON. It is stored with the task, so it holds IDs and never private text. */
  context: Record<string, unknown>
  tools: StepHandler['tools']
  /** For an assistant that runs inside the workflow step. */
  answer(call: StepCall): Promise<unknown>
}

export const bindSteps = (
  services: StepServices,
  handler: StepHandlerName,
  context: Record<string, unknown>,
): BoundSteps => ({
  handler,
  context,
  tools: stepTools(handler),
  answer: (call) => handlers()[handler].answer(services, context, call),
})

/** For an assistant that collects its tasks: the handler and context come from the stored task. */
export const answerStep = (
  services: StepServices,
  { handler, context }: { handler: StepHandlerName; context: unknown },
  call: StepCall,
): Promise<unknown> => handlers()[handler].answer(services, context, call)
