import { editApplication } from '../../job-applier/submission.js'
import { submitted } from '../../job-applier/submission.js'
import { permitsLetter, readTracker, saveApprovedDocuments } from '../../job-applier/tracker.js'
import { z } from 'zod'
import { pikkuSessionlessFunc } from '#pikku/function'
import { readJobSearch } from '../../job-applier/onboarding.js'
import { archiveIntake } from '../../job-applier/scout.js'
import { planTrackerSync } from '../../job-applier/sheets-plan.js'
import { verifyLetterRevision } from '../../job-applier/letters.js'
import { exportPdf, resumePdf } from '../../job-applier/resume-tree.js'
import { prepareApplication, reviewApplicationPacket } from '../../job-applier/applications.js'
import {
  ArchiveBatchOutput,
  ResumeCheckpoint,
  StartApplicationInput,
  StartDiscoveryInput,
  TrackerProposalInput,
  TrackerProposalSummary,
} from '../../schemas/workflow/workflow.schemas.js'

export const ArchiveBatchInput = StartDiscoveryInput.pick({ batchId: true })

export const archiveCapturedJobs = pikkuSessionlessFunc({
  description:
    'Archive an immutable capture batch. Replayed captures reuse their archive fingerprint.',
  input: ArchiveBatchInput,
  output: ArchiveBatchOutput,
  func: async ({ kysely }, { batchId }) =>
    archiveIntake(batchId, undefined, await readJobSearch(kysely)),
})

export const planDiscoveryTracker = pikkuSessionlessFunc({
  description: 'Calculate the Google Sheets proposal without publishing it.',
  input: TrackerProposalInput,
  output: TrackerProposalSummary,
  func: async (_services, { currentIds }) => {
    const plan = planTrackerSync(currentIds)
    return { writes: plan.writes.length, sorts: plan.sort.length }
  },
})

export const prepareApplicationPacket = pikkuSessionlessFunc({
  description:
    'Prepare a local application packet from the selected archived posting and regional materials.',
  input: StartApplicationInput,
  output: ResumeCheckpoint,
  func: async ({ catalogSheets, kysely, logger }, { jobId, region }) => {
    const packet = await editApplication(kysely, jobId, async () =>
      prepareApplication(jobId, region, undefined, await permitsLetter(catalogSheets, jobId)),
    )
    // The person's folder can be closed to the app. The packet is ready either way.
    await exportPdf(kysely, jobId, packet.region, packet.pdf, resumePdf).catch((error: unknown) =>
      logger.warn('The résumé PDF was not put in the person’s folder.', error),
    )
    return { jobId, resumeSha256: packet.resumeSha256, letterVersion: packet.letterVersion }
  },
})

export const VerifyPacketOutput = z.object({ matches: z.boolean() })

export const verifyApplicationPacket = pikkuSessionlessFunc({
  description: 'Recheck the reviewed résumé against the live local application packet.',
  input: ResumeCheckpoint,
  output: VerifyPacketOutput,
  func: async (_services, { jobId, resumeSha256, letterVersion }) => {
    try {
      const checked = await reviewApplicationPacket(jobId, resumeSha256)
      if (letterVersion) await verifyLetterRevision(jobId, letterVersion, checked.region)
      return { matches: true }
    } catch (error) {
      if (
        error instanceof Error &&
        /^(?:Packet changed|Letter changed|Review the exact cover letter)/.test(error.message)
      )
        return { matches: false }
      throw error
    }
  },
})

export const checkOffApprovedDocuments = pikkuSessionlessFunc({
  description:
    'Keep which résumé and cover letter the person approved, and tick their steps, so that a form fill attaches exactly these.',
  input: ResumeCheckpoint,
  func: async ({ kysely, catalogSheets }, { jobId, resumeSha256, letterVersion }, { rpc }) => {
    const read = async () =>
      (await readTracker(kysely, catalogSheets)).jobs.find(({ id }) => id === jobId)
    const job = await read()
    if (!job || submitted(job)) return
    await saveApprovedDocuments(kysely, jobId, { resumeSha256, letterVersion })
    const letter = letterVersion && job.cover === 'allowed' ? (['letter'] as const) : []
    const completed = [...new Set([...job.completed, 'resume' as const, ...letter])]
    if (completed.length === job.completed.length) return
    // The same change as the person's own tick, with all that follows from it, such as the PDF.
    const { version } = (await read())!
    await rpc.invoke('changeJobTracker', { jobId, version, patch: { completed } })
  },
})
