import { wireHTTP } from '#pikku/http'
import { viewPreparedResume } from '../functions/workflow/workflow-packet.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'

wireHTTP({
  method: 'get',
  route: '/job-applier/runs/:runId/resume',
  func: viewPreparedResume,
  auth: false,
  middleware: [localOperator],
})
