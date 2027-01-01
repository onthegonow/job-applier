import { wireHTTP } from '#pikku/http'
import { correctChoice } from '../functions/scoring/choices.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'

wireHTTP({
  method: 'post',
  route: '/search/choices/correct',
  auth: false,
  func: correctChoice,
  middleware: [localOperator],
})
