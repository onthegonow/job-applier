import { wireHTTP } from '#pikku/http'
import { answerOpenPage, followOpenPage } from '../functions/app/open-page.function.js'
import { localOperator, localStream } from '../middleware/local-operator.middleware.js'

// How the open page hears the main thread's `openPage` and answers it.
wireHTTP({
  method: 'get',
  route: '/editor/open-page/:host',
  auth: false,
  sse: true,
  func: followOpenPage,
  middleware: [localStream],
})
wireHTTP({
  method: 'post',
  route: '/editor/open-page',
  auth: false,
  func: answerOpenPage,
  middleware: [localOperator],
})
