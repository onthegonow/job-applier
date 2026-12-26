import { wireHTTP } from '#pikku/http'
import { localOperator } from '../middleware/local-operator.middleware.js'
import { readSetup } from '../functions/editor/setup.function.js'
wireHTTP({
  method: 'post',
  route: '/editor/setup',
  auth: false,
  func: readSetup,
  middleware: [localOperator],
})
