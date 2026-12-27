import { wireHTTP } from '#pikku/http'
import { listMailToSettle, settleMail } from '../functions/mail/mail.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'

wireHTTP({
  method: 'post',
  route: '/mail/review',
  auth: false,
  func: listMailToSettle,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/mail/settle',
  auth: false,
  func: settleMail,
  middleware: [localOperator],
})
