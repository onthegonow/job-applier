import { randomUUID } from 'node:crypto'
import type { Kysely } from 'kysely'
import type { ContentService } from '@pikku/core/services'
import type { z } from 'zod'
import type { DB } from '#job-db/schema.gen.js'
import { BadRequestError, NotFoundError } from '#pikku/error'
import { Transcript } from './interview.schemas.js'
import { markInterviewComplete, restoreStatus } from './interview-status.js'
import { parseTranscriptText } from './transcript-text.js'

const bucket = 'files'
const uploaded = /^interviews\/[0-9a-f-]{36}\.(?:txt|md|vtt|srt)$/

const stored = async (content: ContentService, key: string) =>
  (await content.listFilesByPrefix(bucket, key)).includes(key)

export async function transcriptUpload(content: ContentService, name: string, contentType: string) {
  const extension = /\.(?:txt|md|vtt|srt)$/i.exec(name)?.[0].toLowerCase()
  if (!extension) throw new BadRequestError('Choose a .txt, .md, .vtt or .srt file.')
  // Storage logs its keys, and a file name can name a person or a meeting.
  const fileKey = `interviews/${randomUUID()}${extension}`
  return content.getUploadURL({ bucket, fileKey, contentType })
}

/** A revision seen before changes nothing; a new one joins the interview it belongs to. */
export async function importTranscript(
  db: Kysely<DB>,
  t: z.infer<typeof Transcript>,
  fileKey?: string,
): Promise<{ id: string; duplicate: boolean }> {
  const { source, externalId, revision, title, startedAt, endedAt } = Transcript.parse(t)
  return db.transaction().execute(async (tx) => {
    const known = await tx
      .selectFrom('jobApplierTranscripts')
      .select(['interviewId', 'revision', 'fileKey'])
      .where('source', '=', source)
      .where('externalId', '=', externalId)
      .execute()
    const same = known.find((row) => row.revision === revision)
    if (same) {
      if (fileKey && !same.fileKey)
        await tx
          .updateTable('jobApplierTranscripts')
          .set({ fileKey })
          .where('source', '=', source)
          .where('externalId', '=', externalId)
          .where('revision', '=', revision)
          .execute()
      return { id: same.interviewId, duplicate: true }
    }
    const id = known[0]?.interviewId ?? randomUUID()
    if (known.length) {
      // The old items quote the old words, so this revision is read afresh.
      await tx.deleteFrom('jobApplierInterviewItems').where('interviewId', '=', id).execute()
      await tx.deleteFrom('jobApplierInterviewScores').where('interviewId', '=', id).execute()
      await tx
        .updateTable('jobApplierInterviews')
        .set({ title, startedAt, endedAt, extractionState: 'none', leftOut: 0 })
        .where('id', '=', id)
        .execute()
    } else
      await tx
        .insertInto('jobApplierInterviews')
        .values({ id, title, startedAt, endedAt, createdAt: Date.now() })
        .execute()
    await tx
      .insertInto('jobApplierTranscripts')
      .values({
        interviewId: id,
        source,
        externalId,
        revision,
        dataJson: JSON.stringify(t),
        fileKey: fileKey ?? null,
      })
      .execute()
    return { id, duplicate: false }
  })
}

function readText(name: string, bytes: Uint8Array) {
  let text = ''
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    text = '\0'
  }
  if (text.includes('\0'))
    throw new BadRequestError('This is not a text file. Export the transcript as UTF-8 text.')
  return parseTranscriptText(name, text)
}

/** Imports an uploaded file. The original stays in storage only while a row holds its key. */
export async function importTranscriptFile(
  db: Kysely<DB>,
  content: ContentService,
  { fileKey, name }: { fileKey: string; name: string },
) {
  if (!uploaded.test(fileKey) || !(await stored(content, fileKey)))
    throw new BadRequestError('Upload the transcript first.')
  const bytes = await content.readFileAsBuffer({ bucket, key: fileKey })
  let transcript: z.infer<typeof Transcript>
  try {
    transcript = readText(name, bytes)
  } catch (error) {
    await content.deleteFile({ bucket, key: fileKey })
    throw error
  }
  const result = await importTranscript(db, transcript, fileKey)
  const kept = await db
    .selectFrom('jobApplierTranscripts')
    .select('interviewId')
    .where('fileKey', '=', fileKey)
    .executeTakeFirst()
  if (!kept) await content.deleteFile({ bucket, key: fileKey })
  return result
}

export async function mapInterview(
  db: Kysely<DB>,
  { interviewId, jobId, round }: { interviewId: string; jobId: string | null; round: string },
): Promise<void> {
  await db.transaction().execute(async (tx) => {
    if (jobId)
      await tx
        .selectFrom('jobApplierApplications')
        .select('jobId')
        .where('jobId', '=', jobId)
        .executeTakeFirstOrThrow(() => new NotFoundError('Job not found. Refresh the tracker.'))
    const before = await tx
      .selectFrom('jobApplierInterviews')
      .select('jobId')
      .where('id', '=', interviewId)
      .executeTakeFirst()
    const interview = await tx
      .updateTable('jobApplierInterviews')
      .set({ jobId, round: round.trim(), mappedBy: jobId ? 'user' : null })
      .where('id', '=', interviewId)
      .returning(['startedAt', 'endedAt', 'createdAt'])
      .executeTakeFirstOrThrow(() => new NotFoundError('Interview not found.'))
    if (before?.jobId && before.jobId !== jobId)
      await restoreStatus(tx, { jobId: before.jobId, interviewId })
    if (!jobId) return
    // An imported file carries no times. Its transcript exists, so the call is over.
    const time = interview.endedAt ?? interview.startedAt
    const at = time ? Date.parse(time) : interview.createdAt
    if (at <= Date.now()) await markInterviewComplete(tx, { jobId, interviewId }, at, !!time)
  })
}

/**
 * Files go first and the rows that name them last, so running this again after it
 * stopped anywhere finishes the job.
 */
export async function removeInterview(
  db: Kysely<DB>,
  content: ContentService,
  interviewId: string,
) {
  const files = await db
    .selectFrom('jobApplierTranscripts')
    .select('fileKey')
    .where('interviewId', '=', interviewId)
    .where('fileKey', 'is not', null)
    .execute()
  for (const { fileKey } of files) {
    if (!(await stored(content, fileKey!))) continue
    if (!(await content.deleteFile({ bucket, key: fileKey! })))
      throw new Error('Could not delete the transcript file. Try again.')
  }
  await db.transaction().execute(async (tx) => {
    await tx
      .deleteFrom('jobApplierInterviewScores')
      .where('interviewId', '=', interviewId)
      .execute()
    await tx.deleteFrom('jobApplierInterviewItems').where('interviewId', '=', interviewId).execute()
    await tx.deleteFrom('jobApplierTranscripts').where('interviewId', '=', interviewId).execute()
    await tx.deleteFrom('jobApplierInterviews').where('id', '=', interviewId).execute()
  })
}
