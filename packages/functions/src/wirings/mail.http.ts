import { wireHTTP } from '#pikku/http'
import {
  findMailboxes,
  listMailboxes,
  listMailToSettle,
  settleMail,
} from '../functions/mail/mail.function.js'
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
wireHTTP({
  method: 'post',
  route: '/mail/mailboxes',
  auth: false,
  func: listMailboxes,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/mail/mailboxes/find',
  auth: false,
  func: findMailboxes,
  middleware: [localOperator],
})
