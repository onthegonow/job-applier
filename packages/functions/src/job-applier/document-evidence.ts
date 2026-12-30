import type { Kysely, Transaction } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import type { z } from 'zod'
import { matches, readReview } from './assessment.js'
import type { DocumentContext, Proposal, ResumeQuestion, SavedAnswer } from './outline.schemas.js'
import { digest, jobApplierPaths } from './storage.js'

type Snapshot = z.infer<typeof DocumentContext>

// User notes may support equivalent requirements elsewhere. Prior drafts never
// become facts. Editorial preferences and exclusions belong to their original job.
export async function savedNotes(db: Kysely<DB>, jobId: string, ids: string[]) {
  const links = await db
    .selectFrom('jobApplierNarrativeLinks as link')
    .innerJoin('jobApplierNarratives as n', 'n.id', 'link.narrativeId')
    .select(['n.body', 'link.kind', 'link.requirementId'])
    .where('link.kind', 'in', ['dictation', 'exclusion', 'editorial'])
    .where((eb) =>
      eb.or([
        eb('link.jobId', '=', jobId),
        ...(ids.length
          ? [eb.and([eb('link.kind', '=', 'dictation'), eb('link.requirementId', 'in', ids)])]
          : []),
      ]),
    )
    .orderBy('n.id')
    .orderBy('link.requirementId')
    .execute()
  const notes = new Map<string, { kind: string; body: string; requirements: number[] }>()
  for (const link of links) {
    const key = link.kind + ' ' + link.body
    const note = notes.get(key) ?? {
      kind: link.kind,
      body: link.body,
      requirements: [] as number[],
    }
    const rank = ids.indexOf(link.requirementId) + 1
    if (rank && !note.requirements.includes(rank)) note.requirements.push(rank)
    notes.set(key, note)
  }
  return [...notes.values()]
}

// An answer is one of these notes. `revision` says which question of which run it answers.
const answerTo = (runId: string, question: string) => `answer:${runId}:${question}`
const asked = '\n\nThe question, which states no fact: '
const refused = 'I have nothing to add here. Never claim it, and never ask about it again: '

/** Saves what the person said to a question about their résumé, in place of an earlier answer. */
export async function saveAnswer(
  db: Kysely<DB>,
  data: Pick<Snapshot, 'id' | 'requirements' | 'sourceHash'>,
  runId: string,
  { id, question, requirementIds }: z.infer<typeof ResumeQuestion>,
  /** Null for a no. */
  fact: string | null,
) {
  const body = fact === null ? refused + question : fact + asked + question
  await db.transaction().execute(async (tx) => {
    await clear(tx, data.id, answerTo(runId, id))
    const narrativeId = (await narrativeIds(tx, [body])).get(body)!
    await tx
      .insertInto('jobApplierNarrativeLinks')
      .values(
        data.requirements
          .filter((requirement) => requirementIds.includes(requirement.id))
          .map((requirement) => ({
            ...linkOf(data, requirement),
            narrativeId,
            kind: fact === null ? 'exclusion' : 'dictation',
            revision: answerTo(runId, id),
          })),
      )
      .execute()
  })
}
export const clearAnswer = (db: Kysely<DB>, jobId: string, runId: string, question: string) =>
  db.transaction().execute((tx) => clear(tx, jobId, answerTo(runId, question)))
async function clear(tx: Transaction<DB>, jobId: string, revision: string) {
  const gone = await tx
    .deleteFrom('jobApplierNarrativeLinks')
    .where('jobId', '=', jobId)
    .where('revision', '=', revision)
    .returning('narrativeId')
    .execute()
  if (!gone.length) return
  // What the person took back is not kept, unless something else holds the same words.
  await tx
    .deleteFrom('jobApplierNarratives')
    .where(
      'id',
      'in',
      gone.map(({ narrativeId }) => narrativeId),
    )
    .where('id', 'not in', (e) =>
      e.selectFrom('jobApplierNarrativeLinks').select('jobApplierNarrativeLinks.narrativeId'),
    )
    .execute()
}
/** Every answer the person gave for this job, the newest run's or an earlier one's. */
export async function savedAnswers(db: Kysely<DB>, jobId: string) {
  const links = await db
    .selectFrom('jobApplierNarrativeLinks as link')
    .innerJoin('jobApplierNarratives as n', 'n.id', 'link.narrativeId')
    .select(['n.body', 'link.kind', 'link.revision', 'link.requirementId'])
    .where('link.jobId', '=', jobId)
    .where('link.revision', 'like', 'answer:%')
    .orderBy('n.recordedAt')
    .orderBy('link.revision')
    .execute()
  const answers = new Map<string, z.infer<typeof SavedAnswer>>()
  for (const { body, kind, revision } of links) {
    const at = body.lastIndexOf(asked)
    const [, runId, question] = /^answer:(.*):([^:]+)$/.exec(revision)!
    answers.set(
      revision,
      kind === 'exclusion'
        ? {
            runId,
            question,
            asked: body.slice(refused.length),
            kind: 'no',
            text: '',
          }
        : {
            ...{ runId, question, kind: 'fact' as const },
            ...{
              asked: body.slice(at + asked.length),
              text: body.slice(0, at),
            },
          },
    )
  }
  const no = links.filter(({ kind }) => kind === 'exclusion')
  return {
    answers: [...answers.values()],
    /** The requirements this job never asks about again. */
    declined: [...new Set(no.map(({ requirementId }) => requirementId))],
  }
}

// The page's text and the saved one differ in spaces, separators and capitals only.
const words = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}%+#]+/gu, '')
/**
 * The saved assessment of exactly this résumé against exactly these requirements, by their rank. One of
 * its parent counts too, as long as the job's copy still says the same.
 */
export function currentAssessment(
  { id, region, resume, requirements }: Snapshot,
  paths = jobApplierPaths(),
) {
  const side = region === 'EU' ? ('eu' as const) : ('us' as const)
  for (const document of [side, `${side}-main`, 'eu-enterprise'] as const) {
    const { review } = readReview({ jobId: id, document }, paths)
    if (!review || review.pending || words(review.text) !== words(resume)) continue
    if (review.criteria.length !== requirements.length) continue
    const findings = requirements.flatMap(({ text, quote, importance }, i) => {
      const group = importance === 'preferred' ? ('preferred' as const) : ('core' as const)
      const at = review.criteria.findIndex((c) => matches(c, { text, quote, group }))
      return review.findings[at] ? [{ ...review.findings[at], number: i + 1 }] : []
    })
    if (findings.length === requirements.length) return findings
  }
}

const linkOf = (
  data: Pick<Snapshot, 'id' | 'sourceHash'>,
  requirement: Snapshot['requirements'][number],
) => ({
  jobId: data.id,
  requirementId: requirement.id,
  requirement: requirement.text,
  postingQuote: requirement.quote,
  importance: requirement.importance === 'preferred' ? 'preferred' : 'core',
  sourceHash: data.sourceHash,
})
/** The ID of each text, which is saved first when it is new. */
async function narrativeIds(tx: Transaction<DB>, bodies: string[]) {
  const texts = new Set(bodies)
  const known = await tx
    .selectFrom('jobApplierNarratives')
    .select(['body', 'id'])
    .where('body', 'in', [...texts])
    .execute()
  const byBody = new Map(known.map((row) => [String(row.body), String(row.id)]))
  for (const body of texts) {
    if (byBody.has(body)) continue
    const id = digest(body)
    await tx
      .insertInto('jobApplierNarratives')
      .values({ id, body })
      .onConflict((c) => c.doNothing())
      .execute()
    byBody.set(body, id)
  }
  return byBody
}
export async function indexPassages(
  db: Kysely<DB>,
  data: Pick<Snapshot, 'id' | 'requirements' | 'sourceHash' | 'document'>,
  proposal: {
    validation: Pick<z.infer<typeof Proposal>['validation'], 'findings'>
  },
  revision: string,
) {
  const links = proposal.validation.findings.flatMap((finding) => {
    const requirement = data.requirements[finding.number - 1]
    return finding.quotes.map((body) => ({
      body,
      ...linkOf(data, requirement),
      kind: data.document + '-draft',
      revision,
    }))
  })
  if (!links.length) return
  await db.transaction().execute(async (tx) => {
    const byBody = await narrativeIds(
      tx,
      links.map((l) => l.body),
    )
    for (const { body, ...link } of links) {
      await tx
        .insertInto('jobApplierNarrativeLinks')
        .values({ ...link, narrativeId: byBody.get(body)! })
        .onConflict((c) => c.doNothing())
        .execute()
    }
  })
}
