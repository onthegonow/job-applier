import { generatedLetter } from '../job-applier/generated-letter.js'
import { join } from 'node:path'
import type { Kysely } from 'kysely'
import { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { hasEditor, resume } from '../job-applier/drafts.js'
import { readDraft } from '../job-applier/letters.js'
import { runPath } from '../job-applier/outline.js'
import { digest, jobApplierPaths, listFolder, readJson, savedAt } from '../job-applier/storage.js'
import { acceptedText, idsOf, mainResume, suggestionsFor } from '../learning/learning-store.js'
import type { CommentEntry, DocumentComment, DocumentComments } from './review.schemas.js'

type Db = Kysely<DB>
type Comment = z.infer<typeof DocumentComment>
type Place = { jobId: string; document: 'resume' | 'letter'; region: 'us' | 'eu' }

export function grouped<T>(all: T[], keyOf: (each: T) => string) {
  const groups = new Map<string, T[]>()
  for (const each of all) groups.set(keyOf(each), [...(groups.get(keyOf(each)) ?? []), each])
  return groups
}

export const markupFile = (
  { document, region }: { document: string; region: string },
  owner: string,
  run: string,
  paths = jobApplierPaths(),
) => join(paths.local, 'document-reviews', owner, region, document, digest(run) + '.json')

/** The markup of a document that was saved last, whichever run it is from. */
export function lastMarkup(folder: string) {
  const [last] = listFolder(folder)
    .filter((name) => name.endsWith('.json'))
    .map((name) => join(folder, name))
    .sort((a, b) => savedAt(b) - savedAt(a))
  return last && readJson<string>(last, '')
}

/** Adds what was said and decided. An entry that is there already stays as it is. */
export async function recordComments(
  db: Db,
  { jobId, document, region, run }: Place & { run: string },
  entries: z.infer<typeof CommentEntry>[],
  author: Comment['author'] = 'person',
) {
  if (!entries.length) return
  await db
    .insertInto('jobApplierDocumentComments')
    .values(
      entries.map(({ id, kind, thread, quote, before, after, body }) => ({
        ...{ entryId: id, jobId, document, region, runId: run, thread, kind, author },
        ...{ quote: quote ?? null, body: body ?? null, atMs: Date.now() },
        ...{ textBefore: before ?? null, textAfter: after ?? null },
      })),
    )
    .onConflict((c) => c.doNothing())
    .execute()
}

const Markup = z.object({
  fields: z.record(z.string(), z.string()),
  value: z.array(z.object({ children: z.array(z.record(z.string(), z.unknown())) })),
  discussions: z.array(
    z.object({
      id: z.string(),
      quote: z.string().optional(),
      comments: z.array(z.string()),
      suggestion: z.boolean().optional(),
    }),
  ),
})
const Mark = z.object({ id: z.string(), userId: z.string(), type: z.string() })

/** The comments and the person's own tracked changes that one saved editor state holds. */
function readMarkup(
  place: Place,
  run: string,
  fields: Record<string, string>,
  paths: ReturnType<typeof jobApplierPaths>,
) {
  const saved = readJson<string>(markupFile(place, place.jobId, run, paths), '')
  const markup = saved ? Markup.safeParse(JSON.parse(saved)).data : undefined
  const changes = new Map<string, { before: string; after: string }>()
  for (const leaf of markup?.value.flatMap(({ children }) => children) ?? [])
    for (const [key, value] of Object.entries(leaf)) {
      const mark = key.startsWith('suggestion_') && Mark.safeParse(value).data
      if (!mark || mark.userId !== 'local') continue
      const change = changes.get(mark.id) ?? { before: '', after: '' }
      if (mark.type === 'insert') change.after += String(leaf.text)
      if (mark.type === 'remove') change.before += String(leaf.text)
      changes.set(mark.id, change)
    }
  // The editor drops the markup of a text that was replaced since, so nothing in it is open.
  const live =
    !!markup &&
    Object.keys({ ...fields, ...markup.fields }).every(
      (field) => (fields[field] ?? '') === (markup.fields[field] ?? ''),
    )
  return { discussions: markup?.discussions ?? [], changes, live }
}

export const blank = {
  ...{ undone: false, quote: null, before: null, after: null, reason: null, rejectReason: null },
  ...{ requirementIds: [], replies: [], atMs: null },
}

/** The assistant's résumé suggestions and what became of each one. */
async function suggested(
  db: Db,
  { jobId, region }: Place,
  latest: string,
  { fields, resolved }: { fields: Record<string, string>; resolved: Record<string, string> },
  paths: ReturnType<typeof jobApplierPaths>,
) {
  const main = mainResume(jobId, region, paths)
  const [suggestions, events] = await Promise.all([
    suggestionsFor(db, jobId, main),
    db
      .selectFrom('jobApplierLearningEvents')
      .selectAll()
      .where('jobId', '=', jobId)
      .where('resume', '=', main)
      .where('kind', 'in', ['accept', 'reject', 'undo'])
      .orderBy('eventId')
      .execute(),
  ])
  type Found = { run: string; thread: string; comment: Comment }
  const found: Found[] = []
  const decisions = grouped(events, ({ runId, field }) => JSON.stringify([runId, field]))
  const known = new Map(suggestions.map((s) => [JSON.stringify([s.runId, s.field]), s]))
  for (const key of new Set([...known.keys(), ...decisions.keys()])) {
    const s = known.get(key)
    const decided = decisions.get(key) ?? []
    const [run, thread] = JSON.parse(key) as [string, string]
    const about = {
      ...blank,
      ...{ kind: 'suggestion' as const, author: 'assistant' as const },
      before: s?.originalText ?? null,
      after: s ? acceptedText(s) : null,
      reason: s?.reason || null,
      requirementIds: s ? idsOf(s.requirementIdsJson) : [],
    }
    for (const [i, event] of decided.entries()) {
      if (event.kind === 'undo') continue
      const accepted = event.kind === 'accept'
      found.push({
        ...{ run, thread },
        comment: {
          ...about,
          id: 'event-' + event.eventId,
          state: accepted ? 'accepted' : 'rejected',
          undone: decided[i + 1]?.kind === 'undo',
          before: about.before ?? event.textBefore,
          after: about.after ?? (accepted ? event.textAfter : null),
          rejectReason: event.reason,
          atMs: event.atMs,
        },
      })
    }
    if (!s || (decided.length && decided.at(-1)!.kind !== 'undo')) continue
    const settled =
      resolved[thread] === run || (fields[thread] === s.proposedText && !s.placeholder)
    const state = run !== latest ? 'replaced' : settled ? 'unknown' : 'open'
    found.push({ run, thread, comment: { ...about, id: s.suggestionId, state } })
  }
  return found
}

/**
 * Everything said and decided in the comments of a job's document, from the review markup, the
 * record of résumé suggestions and the record of comments. What none of them holds is left out or
 * has no time: nothing is guessed.
 */
export async function documentComments(
  db: Db,
  place: Place,
  paths = jobApplierPaths(),
): Promise<z.infer<typeof DocumentComments>> {
  const { jobId, document, region } = place
  const letter = document === 'letter'
  const key = { id: jobId, document, region: region === 'eu' ? ('EU' as const) : ('US' as const) }
  const draft = letter ? readDraft(jobId, paths).current : undefined
  const generated = letter ? await generatedLetter(db, jobId) : undefined
  // Before a letter was generated, its markup has no run.
  const latest = letter
    ? (generated?.run ?? 'letter')
    : (readJson<string | null>(runPath(key, paths), null) ?? 'manual')
  const text = letter
    ? { fields: { letter: draft?.text ?? '' }, resolved: {} }
    : hasEditor(region, paths.root)
      ? await resume(region, undefined, paths.root, jobId)
      : null
  const [recorded, found] = await Promise.all([
    db
      .selectFrom('jobApplierDocumentComments')
      .selectAll()
      .where('jobId', '=', jobId)
      .where('document', '=', document)
      .where('region', '=', region)
      .orderBy('atMs')
      .orderBy('entryId')
      .execute(),
    letter || !text ? [] : suggested(db, place, latest, text, paths),
  ])
  const all: Comment[] = []
  const runs = [latest, letter ? 'letter' : 'manual', ...[...found, ...recorded].map(runOf)]
  for (const run of new Set(runs)) {
    const { discussions, changes, live } = readMarkup(place, run, text?.fields ?? {}, paths)
    const entries = recorded.filter((entry) => entry.runId === run)
    const said = grouped(
      entries.filter(({ kind }) => kind === 'comment'),
      ({ thread }) => thread,
    )
    const threads = new Map<string, Comment[]>()
    const add = (thread: string, comment: Comment) =>
      threads.set(thread, [...(threads.get(thread) ?? []), comment])
    const now = run === latest && live ? ('open' as const) : ('replaced' as const)

    for (const each of found) if (each.run === run) add(each.thread, each.comment)
    for (const entry of entries) {
      if (entry.kind === 'comment') continue
      // The editor names the changes of a generated letter `letter:1` and so on.
      const suggestion = entry.thread.startsWith('letter:')
      add(entry.thread, {
        ...blank,
        id: entry.entryId,
        kind: suggestion ? 'suggestion' : entry.author === 'assistant' ? 'letter' : 'change',
        author: suggestion ? 'assistant' : entry.author,
        state: entry.kind === 'accept' ? 'accepted' : 'rejected',
        // It is open again, so the decision was taken back.
        undone: live && changes.has(entry.thread),
        ...{ before: entry.textBefore, after: entry.textAfter, atMs: entry.atMs },
      })
    }
    for (const [id, change] of changes)
      add(id, { ...blank, id, kind: 'change', author: 'person', state: now, ...change })
    for (const { id, quote, suggestion } of discussions) {
      if (suggestion && threads.has(id)) continue
      const kind = suggestion ? ('change' as const) : ('comment' as const)
      // A reply to a change that is gone: it was decided before decisions were recorded.
      const state = suggestion ? ('unknown' as const) : now
      add(id, { ...blank, id, kind, author: 'person', state, quote: quote ?? null })
    }
    // The next letter replaces the markup. The record still has what was said in it.
    for (const [id, [first]] of said)
      if (!threads.has(id))
        add(id, {
          ...blank,
          ...{ id, kind: 'comment', author: 'person', state: 'replaced', quote: first.quote },
        })
    for (const [id, comments] of threads) {
      const written = (said.get(id) ?? []).map(({ body, atMs }) => ({ text: body ?? '', atMs }))
      const kept = discussions.find((thread) => thread.id === id)?.comments ?? []
      const replies = kept.map((text) => {
        const at = written.findIndex((reply) => reply.text === text)
        return at < 0 ? { text, atMs: null } : written.splice(at, 1)[0]
      })
      comments.at(-1)!.replies = [...replies, ...written]
    }
    all.push(...[...threads.values()].flat())
  }
  const time = ({ atMs, replies }: Comment) => atMs ?? replies.at(-1)?.atMs ?? 0
  return {
    open: all.filter(({ state }) => state === 'open'),
    history: all.filter(({ state }) => state !== 'open').sort((a, b) => time(b) - time(a)),
  }
}
const runOf = (each: { run: string } | { runId: string }) => ('run' in each ? each.run : each.runId)
