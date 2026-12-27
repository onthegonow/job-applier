import { wireHTTP } from '#pikku/http'
import { setUpBrowser } from '../functions/app/browser.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'

wireHTTP({
  method: 'post',
  route: '/browser/setup',
  auth: false,
  func: setUpBrowser,
  middleware: [localOperator],
})
