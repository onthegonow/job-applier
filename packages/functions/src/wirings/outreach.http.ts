import { wireHTTP } from '#pikku/http'
import { localOperator } from '../middleware/local-operator.middleware.js'
import { manageOutreach } from '../functions/editor/outreach.function.js'
wireHTTP({
  method: 'post',
  route: '/editor/outreach',
  auth: false,
  func: manageOutreach,
  middleware: [localOperator],
})
