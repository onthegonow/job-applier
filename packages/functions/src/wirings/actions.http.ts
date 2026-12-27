import { wireHTTP } from '#pikku/http'
import { readActionItems } from '../functions/actions/actions.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'
wireHTTP({
  method: 'post',
  route: '/editor/actions',
  auth: false,
  func: readActionItems,
  middleware: [localOperator],
})
