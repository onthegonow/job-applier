import { pikkuWorkflowFunc } from '#pikku/workflow'
import { CodexTicket, CodexResult } from '../job-applier/codex.schemas.js'

export const dispatchCodex = pikkuWorkflowFunc({
  description:
    'Process one explicitly requested Codex action by its unique request or review revision.',
  auth: false,
  input: CodexTicket,
  output: CodexResult,
  func: async (_services, data, { workflow }) => {
    await workflow.do('Run and verify the requested Codex turn', 'runCodexTurn', data, {
      retries: 2,
      retryDelay: '5s',
    })
    return await workflow.do('Publish application activity', 'publishCodexOutcome', data, {
      retries: 3,
      retryDelay: '2s',
    })
  },
})
