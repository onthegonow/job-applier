import { wireHTTP } from '#pikku/http'
import { localOperator } from '../middleware/local-operator.middleware.js'
import { readAgentUpdates } from '../functions/inbox/inbox.function.js'
wireHTTP({
  method: 'post',
  route: '/editor/events',
  auth: false,
  func: readAgentUpdates,
  middleware: [localOperator],
})
