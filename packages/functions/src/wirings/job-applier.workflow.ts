import type { z } from 'zod'
import { pikkuWorkflowFunc } from '#pikku/workflow'
import {
  ApplicationResult,
  DiscoveryResult,
  ReviewDecision,
  StartApplicationInput,
  StartDiscoveryInput,
} from '../schemas/workflow/workflow.schemas.js'

// Pikku reads the reason from a literal in this file. `application-review.ts` names the same gate.
export const applicationReviewReason = 'Review the prepared application'

export const discoverOpportunities = pikkuWorkflowFunc({
  description: 'Archive a captured batch of job listings and prepare an optional tracker proposal.',
  input: StartDiscoveryInput,
  output: DiscoveryResult,
  auth: false,
  func: async (_services, data, { workflow }) => {
    const archived = await workflow.do(
      'Archive captured jobs',
      'archiveCapturedJobs',
      { batchId: data.batchId },
      {
        retries: 3,
        retryDelay: '2s',
      },
    )
    if (data.currentIds) {
      await workflow.do(
        'Prepare tracker proposal',
        'planDiscoveryTracker',
        { currentIds: data.currentIds },
        {
          retries: 2,
          retryDelay: '2s',
        },
      )
    }
    // Last, because the proposal above reads only the archive and need not wait for it.
    await workflow.do(
      'Link archived jobs to companies',
      'reconcileApplications',
      {},
      {
        retries: 0,
      },
    )
    return { jobIds: archived.jobIds, trackerPlanned: !!data.currentIds }
  },
})

export const reviewApplication = pikkuWorkflowFunc({
  description:
    'Prepare an application, wait for the operator and verify the exact reviewed résumé.',
  input: StartApplicationInput,
  output: ApplicationResult,
  auth: false,
  func: async (_services, data, { workflow }): Promise<z.infer<typeof ApplicationResult>> => {
    const requirements = await workflow.do(
      'Review job requirements in the local catalog',
      'reviewJobRequirements',
      { jobId: data.jobId, source: data.source },
      {
        retries: 2,
        retryDelay: '3s',
      },
    )
    const packet = await workflow.do(
      'Prepare local application',
      'prepareApplicationPacket',
      data,
      {
        retries: 2,
        retryDelay: '3s',
      },
    )
    const review = await workflow.approval(applicationReviewReason, {
      schema: ReviewDecision,
      approvers: 'any',
      expiry: '7d',
    })
    if (review.status === 'expired') return { ...packet, requirements, outcome: 'expired' }
    if (!review.data.approve) return { ...packet, requirements, outcome: 'declined' }
    if (review.data.resumeSha256 !== packet.resumeSha256)
      return { ...packet, requirements, outcome: 'changed' }
    const verified = await workflow.do(
      'Verify reviewed application',
      'verifyApplicationPacket',
      packet,
      {
        retries: 1,
        retryDelay: '2s',
      },
    )
    if (!verified.matches) return { ...packet, requirements, outcome: 'changed' }
    await workflow.do('Check off the approved documents', 'checkOffApprovedDocuments', packet, {
      retries: 2,
      retryDelay: '2s',
    })
    return { ...packet, requirements, outcome: 'reviewed' }
  },
})
