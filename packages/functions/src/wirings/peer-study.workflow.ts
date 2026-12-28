import { pikkuWorkflowFunc } from '#pikku/workflow'
import { StudyRolePeersInput, StudyRolePeersResult } from '../job-applier/peer-study.schemas.js'

// A placeholder: it reads nobody yet, and says so on the study.
export const studyRolePeers = pikkuWorkflowFunc({
  description: 'Find and read people who hold a role. Nobody is contacted.',
  auth: false,
  input: StudyRolePeersInput,
  output: StudyRolePeersResult,
  func: async (_services, data, { workflow }) => {
    const settled = await workflow.do(
      'Settle the study',
      'settlePeerStudy',
      { studyId: data.studyId, state: 'failed', problem: 'not_built' },
      { retries: 2, retryDelay: '2s' },
    )
    if (!settled.kept) return { outcome: 'deleted' as const }
    return { outcome: 'failed' as const }
  },
})
