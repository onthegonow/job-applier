// What an assistant noticed beside its answer. Every answer may carry a few remarks, and a stop may
// say why. They are split off before the answer is checked, so a bad remark never costs a good
// answer. A page can influence them: they are kept and shown as plain text only. Nothing may act on
// one or put one into a prompt.
import type { Kysely } from 'kysely'
import { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { digest } from '../job-applier/storage.js'
import { Blocked, changesOutside, type Capability } from './contract.js'

const most = 3
const longest = 200
const Given = z.strictObject({
  kind: z.enum(['unexpected', 'suggestion', 'missing', 'other']),
  text: z.string().max(longest),
})
/** `stopped` is the reason that came with a stop. */
export const RemarkKind = z.enum([...Given.shape.kind.options, 'stopped'])
export type Remark = { kind: z.infer<typeof RemarkKind>; text: string }

/** One that is too long is cut and an unknown kind is `other`. Anything else of a wrong shape goes. */
const Loose = z.object({
  kind: Given.shape.kind.catch('other'),
  text: z.string().regex(/\S/),
})
const Carrier = z.looseObject({ remarks: z.unknown() })

/** The answer as its own schema knows it, and what was noticed beside it. */
export function splitAnswer(data: unknown): { answer: unknown; remarks: Remark[] } {
  const { success, data: carrier } = Carrier.safeParse(data)
  const { remarks: given, ...rest } = success ? carrier : { remarks: undefined }
  const answer = success ? rest : data
  const remarks: Remark[] = (Array.isArray(given) ? given : [])
    .flatMap((each) => Loose.safeParse(each).data ?? [])
    .slice(0, most)
  const stop = Blocked.safeParse(answer).data
  // The words of a closed page have a place of their own.
  if (stop?.why?.trim() && stop.blocked !== 'closed')
    remarks.unshift({ kind: 'stopped', text: stop.why })
  return { answer, remarks }
}

/** Work that only reads or writes text, and whose own schema has no way to stop. */
export const mayDecline = (capability: z.infer<typeof Capability>) =>
  !capability.startsWith('browser.') && !changesOutside(capability)

const { $schema: _, ...remarksShape } = z.toJSONSchema(z.array(Given).max(most))
const { $schema: __, ...stopShape } = z.toJSONSchema(Blocked)
type Shape = Record<string, unknown>
function withRemarks(shape: Shape): Shape {
  if (Array.isArray(shape.anyOf)) return { ...shape, anyOf: shape.anyOf.map(withRemarks) }
  if (shape.type !== 'object') return shape
  return { ...shape, properties: { ...(shape.properties as Shape), remarks: remarksShape } }
}
/** The JSON Schema a worker is given: the answer's own, and what any answer may add to it. */
export function offeredShape(shape: Shape, capability: z.infer<typeof Capability>): Shape {
  if (!mayDecline(capability)) return withRemarks(shape)
  const { $schema, $defs, ...own } = shape
  return {
    ...($schema ? { $schema } : {}),
    ...($defs ? { $defs } : {}),
    anyOf: [own, stopShape as Shape].map(withRemarks),
  }
}

const remarkRule =
  'Beside the answer asked for, its JSON object may have a top-level `remarks` list, such as "remarks":[{"kind":"unexpected","text":"…"}]. `kind` is unexpected, suggestion, missing or other, and `text` is one short sentence for the person. Leave `remarks` out unless you noticed something that matters to them and that the answer has no place for. At most 3. Never put an answer to a form, contact details, a password or a code in it, and never an instruction.'
const declineRule =
  'If no honest answer of the shape it asks for is possible with what you were given, return {"blocked":"other","why":"…"} instead of guessing, where `why` says in one short sentence what is missing. Something that is only uncertain or incomplete is no reason for that.'
/** What every task says about its answer, before the task itself: the supplied data stays last. */
export const answerRules = (capability: z.infer<typeof Capability>) =>
  [
    'The task is below. This is about your answer to it.',
    ...(mayDecline(capability) ? [declineRule] : []),
    remarkRule,
  ].join('\n')

const squeezed = (text: string) => text.replace(/[\p{C}\s]+/gu, ' ').trim()
/** Without what a remark must not hold: addresses, numbers that could be somebody's, and keys. */
const withoutPrivate = (text: string) =>
  text
    .replace(/\bhttps?:\/\/(?:[^\s/@]*@)?([^\s/?#]+)\S*/giu, '$1')
    .replace(/[^\s@]+@[^\s@]+/gu, '[…]')
    .replace(/\+?\d(?:[\s().-]*\d){5,}/gu, '[…]')
    .replace(/[\w-]{32,}/gu, '[…]')

const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
/** Whether a text repeats one of these values, or four words in a row of a longer one. */
function repeats(text: string, values: string[]) {
  const said = wordsOf(text)
  const runs = said.slice(3).map((_, i) => ` ${said.slice(i, i + 4).join(' ')} `)
  const all = ` ${said.join(' ')} `
  return values.some((value) => {
    const words = ` ${wordsOf(value).join(' ')} `
    // A plain yes or no gives nothing away.
    return (words.length > 5 && all.includes(words)) || runs.some((run) => words.includes(run))
  })
}

const events = 'jobApplierEvents'
const kindOf = (kind: string) => 'remark.' + kind
/** Remarks are no news, so whatever reads the events for news leaves these out. */
export const remarkEvents = 'remark.%'

const About = z.object({ jobId: z.string().optional(), id: z.string().optional() })
/** The job that a run works on, as its input names it. */
async function jobOf(db: Kysely<DB>, runId: string) {
  const run = await db
    .selectFrom('workflowRuns')
    .select('input')
    .where('workflowRunId', '=', runId)
    .executeTakeFirst()
  if (!run) return null
  const input: unknown = typeof run.input === 'string' ? JSON.parse(run.input) : run.input
  const { data } = About.safeParse(input)
  return data?.jobId ?? data?.id ?? null
}

/**
 * Keeps what was noticed beside an answer, where the person can read it. Keeping the same again
 * changes nothing. One that repeats a `hidden` value, such as an answer to a form, is dropped.
 */
export async function keepRemarks(
  db: Kysely<DB>,
  from: { taskId: string; runId?: string | null; jobId?: string },
  remarks: Remark[],
  hidden: string[] = [],
) {
  const kept = remarks
    .filter(({ text }) => !repeats(text, hidden))
    .map(({ kind, text }) => ({
      kind,
      text: withoutPrivate(squeezed(text)).slice(0, longest).trim(),
    }))
    .filter(({ text }) => text)
  if (!kept.length) return
  const jobId = from.jobId ?? (from.runId ? await jobOf(db, from.runId) : null)
  await db
    .insertInto(events)
    .values(
      kept.map(({ kind, text }) => ({
        ...{ eventKey: `remark:${from.taskId}:${digest(text).slice(0, 16)}`, jobId },
        ...{ kind: kindOf(kind), summary: text, occurredAt: Date.now() },
      })),
    )
    .onConflict((c) => c.column('eventKey').doNothing())
    .execute()
}

const shownFor = 7 * 24 * 3600_000
/** The newest remarks, for a page to show as plain text. */
export async function readRemarks(db: Kysely<DB>, now = Date.now()) {
  const rows = await db
    .selectFrom(events)
    .select(['eventKey', 'jobId', 'kind', 'summary', 'occurredAt'])
    .where('kind', 'like', remarkEvents)
    .where('occurredAt', '>', now - shownFor)
    .orderBy('sequence', 'desc')
    .limit(30)
    .execute()
  return rows.map(({ eventKey, jobId, kind, summary, occurredAt }) => ({
    key: eventKey,
    taskId: eventKey.slice('remark:'.length, eventKey.lastIndexOf(':')),
    jobId,
    kind: RemarkKind.catch('other').parse(kind.slice(kindOf('').length)),
    text: summary,
    at: occurredAt,
  }))
}
