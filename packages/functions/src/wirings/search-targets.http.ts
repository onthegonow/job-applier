import { wireHTTP } from '#pikku/http'
import { readSearchTargets, saveSearchTargets } from '../functions/app/search-targets.function.js'
import { localOperator } from '../middleware/local-operator.middleware.js'

wireHTTP({
  method: 'post',
  route: '/search/targets/read',
  auth: false,
  func: readSearchTargets,
  middleware: [localOperator],
})
wireHTTP({
  method: 'post',
  route: '/search/targets/save',
  auth: false,
  func: saveSearchTargets,
  middleware: [localOperator],
})
