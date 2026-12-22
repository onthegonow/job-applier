import { wireHTTP } from '#pikku/http'
import { localOperator } from '../middleware/local-operator.middleware.js'
import { getCodexStatus, respondToBrave } from '../functions/workflow/codex.function.js'
wireHTTP({
  method: 'post',
  route: '/editor/codex/status',
  func: getCodexStatus,
  auth: false,
  middleware: [localOperator],
})

wireHTTP({
  method: 'post',
  route: '/editor/codex/brave',
  func: respondToBrave,
  auth: false,
  middleware: [localOperator],
})
