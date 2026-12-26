import { wireHTTP } from '#pikku/http'
import { setUpAssistant } from '../functions/providers/provider.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'

wireHTTP({
  method: 'post',
  route: '/assistant/setup',
  auth: false,
  func: setUpAssistant,
  middleware: [localOperator],
})
