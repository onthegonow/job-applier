import { wireHTTP } from '#pikku/http'
import { claimNotifications, readMenuState } from '../functions/actions/notify.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'
wireHTTP({
  method: 'post',
  route: '/editor/menu',
  auth: false,
  func: readMenuState,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/notify/claim',
  auth: false,
  func: claimNotifications,
  middleware: [localOperator],
})
