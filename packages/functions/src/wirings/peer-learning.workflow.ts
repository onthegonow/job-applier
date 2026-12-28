import { pikkuWorkflowFunc } from '#pikku/workflow'
import { LearnFromPeersInput, LearnFromPeersResult } from '../job-applier/peer-study.schemas.js'

// A placeholder: it learns nothing yet, and says so on the study.
export const learnFromPeers = pikkuWorkflowFunc({
  description: 'Learn from the examples the person voted up. Nothing is applied.',
  auth: false,
  input: LearnFromPeersInput,
  output: LearnFromPeersResult,
  func: async (_services, data, { workflow }) => {
    const settled = await workflow.do(
      'Settle the learning',
      'settlePeerLearning',
      { studyId: data.studyId, learnState: 'failed', problem: 'not_built' },
      { retries: 2, retryDelay: '2s' },
    )
    if (!settled.kept) return { outcome: 'deleted' as const }
    return { outcome: 'failed' as const }
  },
})
