import { wireHTTP } from '#pikku/http'
import { localOperator } from '../middleware/local-operator.middleware.js'
import { getCodexStatus } from '../functions/workflow/codex.function.js'
wireHTTP({
  method: 'post',
  route: '/editor/codex/status',
  func: getCodexStatus,
  auth: false,
  middleware: [localOperator],
})
