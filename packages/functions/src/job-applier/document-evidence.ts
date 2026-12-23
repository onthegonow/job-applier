import type { Kysely } from 'kysely'
import type { DB } from '#job-db/schema.gen.js'
import type { z } from 'zod'
import type { DocumentContext, Proposal } from './outline.schemas.js'
import { digest } from './storage.js'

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
export async function indexPassages(
  db: Kysely<DB>,
  data: Pick<Snapshot, 'id' | 'requirements' | 'sourceHash' | 'document'>,
  proposal: { validation: Pick<z.infer<typeof Proposal>['validation'], 'findings'> },
  revision: string,
) {
  const links = proposal.validation.findings.flatMap((finding) => {
    const requirement = data.requirements[finding.number - 1]
    return finding.quotes.map((body) => ({
      body,
      jobId: data.id,
      requirementId: requirement.id,
      requirement: requirement.text,
      postingQuote: requirement.quote,
      importance: requirement.importance === 'preferred' ? 'preferred' : 'core',
      sourceHash: data.sourceHash,
      kind: data.document + '-draft',
      revision,
    }))
  })
  if (!links.length) return
  await db.transaction().execute(async (tx) => {
    const texts = new Set(links.map((l) => l.body))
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
    for (const { body, ...link } of links) {
      await tx
        .insertInto('jobApplierNarrativeLinks')
        .values({ ...link, narrativeId: byBody.get(body)! })
        .onConflict((c) => c.doNothing())
        .execute()
    }
  })
}
