import { editApplication } from '../../job-applier/submission.js'
import { permitsLetter } from '../../job-applier/tracker.js'
import { z } from 'zod'
import { pikkuSessionlessFunc } from '#pikku/function'
import { readJobSearch } from '../../job-applier/onboarding.js'
import { archiveIntake } from '../../job-applier/scout.js'
import { planTrackerSync } from '../../job-applier/sheets-plan.js'
import { verifyLetterRevision } from '../../job-applier/letters.js'
import { prepareApplication, reviewApplicationPacket } from '../../job-applier/applications.js'
import {
  ArchiveBatchOutput,
  ResumeCheckpoint,
  StartApplicationInput,
  StartDiscoveryInput,
  TrackerProposalInput,
  TrackerProposalSummary,
} from './workflow.schemas.js'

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
  func: async ({ catalogSheets, kysely }, { jobId, region }) => {
    const packet = await editApplication(kysely, jobId, async () =>
      prepareApplication(jobId, region, undefined, await permitsLetter(catalogSheets, jobId)),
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
