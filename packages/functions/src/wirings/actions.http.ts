import { wireHTTP } from '#pikku/http'
import {
  mailSettings,
  markResultsSeen,
  readActionItems,
  readAssistantRemarks,
  refreshIntervals,
} from '../functions/actions/actions.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'
wireHTTP({
  method: 'post',
  route: '/editor/actions',
  auth: false,
  func: readActionItems,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/remarks',
  auth: false,
  func: readAssistantRemarks,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/actions/seen',
  auth: false,
  func: markResultsSeen,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/mail/settings',
  auth: false,
  func: mailSettings,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/editor/refresh/intervals',
  auth: false,
  func: refreshIntervals,
  middleware: [localOperator],
})
