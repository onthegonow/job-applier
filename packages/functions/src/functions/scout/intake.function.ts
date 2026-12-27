import { z } from 'zod'
import { BadRequestError } from '#pikku/error'
import { pikkuSessionlessFunc } from '#pikku/function'
import { getIntake, newIntake, receiveIntake } from '../../job-applier/scout.js'

export const newScoutIntakeInput = z.object({})
export const newScoutIntakeOutput = z.object({
  batchId: z.string(),
  expiresAt: z.number(),
  path: z.string(),
})
export const scoutIntakePageInput = z.object({ token: z.string().regex(/^[\w-]{32}$/) })
export const scoutIntakeSubmitInput = scoutIntakePageInput.extend({
  jobs: z.string().min(1).max(8_000_000),
})

const title =
  '<!doctype html><meta charset="utf-8"><title>Opportunity Scout</title><h1>Local job downloads</h1>'
const form =
  '<form method="post"><label>Expanded postings<textarea name="jobs" rows="12" cols="72"></textarea></label><p><button>Save locally</button></p></form>'
const headers = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; form-action 'self'; frame-ancestors 'none'",
  'Referrer-Policy': 'strict-origin',
  'X-Content-Type-Options': 'nosniff',
}

export const createScoutIntake = pikkuSessionlessFunc({
  auth: false,
  description:
    'Creates a five minute capture link for importing expanded job postings from any site.',
  input: newScoutIntakeInput,
  output: newScoutIntakeOutput,
  func: async () => newIntake('local-operator'),
})

export const showScoutIntake = pikkuSessionlessFunc({
  auth: false,
  readonly: true,
  description: 'Shows the local capture form to the holder of a valid one-use link.',
  input: scoutIntakePageInput,
  func: async (_services, { token }) => {
    try {
      const intake = getIntake(token)
      return new Response(
        title + (intake.saved ? `<p>Batch ${intake.batchId} already received.</p>` : form),
        { headers },
      )
    } catch {
      return new Response(
        title + '<p>This capture link has expired. Create a new one in Job Applier.</p>',
        { status: 404, headers },
      )
    }
  },
})

export const submitScoutIntake = pikkuSessionlessFunc({
  auth: false,
  description:
    'Receives a batch through an unexpired local capture link and saves the original descriptions.',
  input: scoutIntakeSubmitInput,
  errors: [BadRequestError],
  func: async (_services, { token, jobs }) => {
    try {
      const intake = await receiveIntake(token, JSON.parse(jobs))
      return new Response(
        title + `<p>Saved ${intake.count} postings to ${intake.batchId}.json</p>`,
        { headers },
      )
    } catch {
      throw new BadRequestError(
        'Invalid, duplicate, or incomplete posting batch, or the intake link has expired or been used.',
      )
    }
  },
})
